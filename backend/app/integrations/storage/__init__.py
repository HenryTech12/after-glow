"""Object storage behind one interface (D-070): any S3-compatible service. MinIO locally,
Cloudflare R2 in production; the code is the same, only the endpoint and keys differ.

Video never passes through the API: browsers PUT upload parts straight to storage on presigned
URLs, and workers read objects on presigned GET URLs. Buckets are private.

Multipart uploads carry SHA-256 checksums of type COMPOSITE (R2 and MinIO both support it): each
part URL is signed for that part's checksum, storage refuses a part whose bytes do not match it,
and the completed object's checksum is the SHA-256 of the parts' SHA-256s. So the whole file is
verified without reading it back.

boto3 is synchronous: the API calls it through `asyncio.to_thread`, workers directly.
"""

import base64
import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from app.core.config import Settings

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client


class StorageError(Exception):
    """Storage refused or failed an operation (with the provider's error code)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code


@dataclass(frozen=True)
class StoredPart:
    number: int
    size: int
    etag: str
    # Base64 SHA-256 of the part, as storage verified it on receipt.
    sha256: str


@dataclass(frozen=True)
class StoredObject:
    size: int
    content_type: str
    # Composite checksum: base64 SHA-256 of the parts' SHA-256s, then "-<parts>".
    sha256: str | None


def part_checksum(digest_hex: str) -> str:
    """A part's SHA-256 (hex, as the browser sends it) in the base64 form S3 headers use."""
    return base64.b64encode(bytes.fromhex(digest_hex)).decode()


def composite_hex(part_checksums: list[str]) -> str:
    """The whole file's checksum from its parts' (base64) checksums, in hex: SHA-256 of the
    concatenated part digests. The browser computes the same from the same parts."""
    joined = b"".join(base64.b64decode(c) for c in part_checksums)
    return hashlib.sha256(joined).hexdigest()


class Storage:
    def __init__(self, settings: Settings) -> None:
        config = Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            retries={"max_attempts": 4, "mode": "standard"},
            connect_timeout=5,
            read_timeout=30,
        )
        common: dict[str, Any] = {
            "aws_access_key_id": settings.s3_access_key,
            "aws_secret_access_key": settings.s3_secret_key,
            "region_name": settings.s3_region,
            "config": config,
        }
        self._client: S3Client = boto3.client("s3", endpoint_url=settings.s3_endpoint_url, **common)
        # Signs URLs for the address that browsers and the sandbox reach storage at.
        self._signer: S3Client = boto3.client(
            "s3", endpoint_url=settings.storage_public_url, **common
        )
        self.uploads_bucket = settings.s3_bucket_uploads
        self.media_bucket = settings.s3_bucket_media

    # ---- Multipart uploads ------------------------------------------------------------------

    def create_multipart(self, key: str, content_type: str) -> str:
        try:
            response = self._client.create_multipart_upload(
                Bucket=self.uploads_bucket,
                Key=key,
                ContentType=content_type,
                ChecksumAlgorithm="SHA256",
                ChecksumType="COMPOSITE",
            )
        except ClientError as err:
            raise _error(err) from err
        return response["UploadId"]

    def part_url(self, key: str, upload_id: str, number: int, sha256_b64: str, expires: int) -> str:
        """A URL to PUT one part, valid only with that part's checksum header
        (`x-amz-checksum-sha256`), which storage then checks against the bytes."""
        return self._signer.generate_presigned_url(
            "upload_part",
            Params={
                "Bucket": self.uploads_bucket,
                "Key": key,
                "UploadId": upload_id,
                "PartNumber": number,
                "ChecksumSHA256": sha256_b64,
            },
            ExpiresIn=expires,
        )

    def list_parts(self, key: str, upload_id: str) -> list[StoredPart]:
        parts: list[StoredPart] = []
        marker = 0
        try:
            while True:
                page = self._client.list_parts(
                    Bucket=self.uploads_bucket,
                    Key=key,
                    UploadId=upload_id,
                    PartNumberMarker=marker,
                    MaxParts=1000,
                )
                for p in page.get("Parts", []):
                    parts.append(
                        StoredPart(
                            number=p["PartNumber"],
                            size=p["Size"],
                            etag=p["ETag"].strip('"'),
                            sha256=p.get("ChecksumSHA256", ""),
                        )
                    )
                if not page.get("IsTruncated"):
                    return parts
                marker = int(page["NextPartNumberMarker"])
        except ClientError as err:
            raise _error(err) from err

    def complete_multipart(self, key: str, upload_id: str, parts: list[StoredPart]) -> str:
        """Completes the upload with these parts; returns the composite checksum."""
        try:
            response = self._client.complete_multipart_upload(
                Bucket=self.uploads_bucket,
                Key=key,
                UploadId=upload_id,
                MultipartUpload={
                    "Parts": [
                        {"PartNumber": p.number, "ETag": f'"{p.etag}"', "ChecksumSHA256": p.sha256}
                        for p in parts
                    ]
                },
            )
        except ClientError as err:
            raise _error(err) from err
        return response.get("ChecksumSHA256", "")

    def abort_multipart(self, key: str, upload_id: str) -> None:
        try:
            self._client.abort_multipart_upload(
                Bucket=self.uploads_bucket, Key=key, UploadId=upload_id
            )
        except ClientError as err:
            error = _error(err)
            if error.code != "NoSuchUpload":
                raise error from err

    # ---- Objects ----------------------------------------------------------------------------

    def head(self, key: str) -> StoredObject | None:
        try:
            response = self._client.head_object(
                Bucket=self.uploads_bucket, Key=key, ChecksumMode="ENABLED"
            )
        except ClientError as err:
            error = _error(err)
            if error.code in ("404", "NoSuchKey", "NotFound"):
                return None
            raise error from err
        return StoredObject(
            size=response["ContentLength"],
            content_type=response.get("ContentType", ""),
            sha256=response.get("ChecksumSHA256"),
        )

    def put_source(self, key: str, path: Path, content_type: str) -> None:
        """Stores a local file in the uploads bucket: operator tools only (the encode report,
        tests). Viewers' and creators' files always come through the multipart flow."""
        try:
            self._client.upload_file(
                str(path), self.uploads_bucket, key, ExtraArgs={"ContentType": content_type}
            )
        except ClientError as err:
            raise _error(err) from err

    def read_url(self, key: str, expires: int) -> str:
        """A short-lived URL to read an upload, for the sandbox's relay in the worker (so on the
        internal endpoint); never given to viewers."""
        return self._client.generate_presigned_url(
            "get_object", Params={"Bucket": self.uploads_bucket, "Key": key}, ExpiresIn=expires
        )

    def put_url(self, key: str, content_type: str, size: int, sha256_b64: str, expires: int) -> str:
        """A URL to PUT one small file (an episode still, D-104) in one request, valid only
        with that type, length and checksum (`Content-Type`, `Content-Length`,
        `x-amz-checksum-sha256`), which storage then checks against the bytes."""
        return self._signer.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": self.uploads_bucket,
                "Key": key,
                "ContentType": content_type,
                "ContentLength": size,
                "ChecksumSHA256": sha256_b64,
            },
            ExpiresIn=expires,
        )

    def media_read_url(self, key: str, expires: int) -> str:
        """A short-lived URL to read one encoded file (a poster frame) for the sandbox's relay
        in the worker; never given to viewers."""
        return self._client.generate_presigned_url(
            "get_object", Params={"Bucket": self.media_bucket, "Key": key}, ExpiresIn=expires
        )

    def delete(self, key: str) -> None:
        try:
            self._client.delete_object(Bucket=self.uploads_bucket, Key=key)
        except ClientError as err:
            raise _error(err) from err

    # ---- Encoded media (D-071) -------------------------------------------------------------
    # The private media bucket holds every rendition; viewers never get these URLs. Playback
    # (Increment 8) serves them only through short-lived signed CDN URLs.

    def put_media(self, key: str, body: bytes | Path, content_type: str, cache: str) -> int:
        """Stores one file of encoded output; returns its size."""
        data = body.read_bytes() if isinstance(body, Path) else body
        try:
            self._client.put_object(
                Bucket=self.media_bucket,
                Key=key,
                Body=data,
                ContentType=content_type,
                CacheControl=cache,
            )
        except ClientError as err:
            raise _error(err) from err
        return len(data)

    def list_media(self, prefix: str) -> dict[str, int]:
        """Keys under the prefix, with their sizes."""
        out: dict[str, int] = {}
        token: str | None = None
        try:
            while True:
                page = (
                    self._client.list_objects_v2(
                        Bucket=self.media_bucket, Prefix=prefix, ContinuationToken=token
                    )
                    if token
                    else self._client.list_objects_v2(Bucket=self.media_bucket, Prefix=prefix)
                )
                for item in page.get("Contents", []):
                    out[item["Key"]] = item["Size"]
                if not page.get("IsTruncated"):
                    return out
                token = page.get("NextContinuationToken")
        except ClientError as err:
            raise _error(err) from err

    def get_media(self, key: str) -> bytes:
        try:
            return self._client.get_object(Bucket=self.media_bucket, Key=key)["Body"].read()
        except ClientError as err:
            raise _error(err) from err

    def delete_media_prefix(self, prefix: str) -> int:
        """Deletes every key under the prefix (a rendition being made again); returns how many."""
        keys = list(self.list_media(prefix))
        try:
            for i in range(0, len(keys), 1000):
                self._client.delete_objects(
                    Bucket=self.media_bucket,
                    Delete={"Objects": [{"Key": k} for k in keys[i : i + 1000]], "Quiet": True},
                )
        except ClientError as err:
            raise _error(err) from err
        return len(keys)

    # ---- Buckets ----------------------------------------------------------------------------

    def ensure_buckets(self) -> None:
        """Creates the private buckets if missing (development and tests; production buckets
        are made in the provider's dashboard, see RUNBOOK)."""
        for bucket in (self.uploads_bucket, self.media_bucket):
            try:
                self._client.head_bucket(Bucket=bucket)
            except ClientError:
                self._client.create_bucket(Bucket=bucket)

    def apply_cors(self, origins: list[str]) -> Any:
        """The uploads bucket's CORS rule (R2): only these exact origins, PUT only, the part
        checksum header, and ETag readable (the browser needs each part's ETag). Returns it."""
        rule = cors_rule(origins)
        try:
            self._client.put_bucket_cors(
                Bucket=self.uploads_bucket, CORSConfiguration={"CORSRules": [rule]}
            )
        except ClientError as err:
            raise _error(err) from err
        return rule


def cors_rule(origins: list[str]) -> Any:
    for origin in origins:
        if "*" in origin or not origin.startswith(("https://", "http://localhost")):
            raise ValueError(f"CORS origins must be exact https origins, not {origin!r}")
    return {
        "AllowedOrigins": list(origins),
        "AllowedMethods": ["PUT"],
        "AllowedHeaders": ["content-type", "x-amz-checksum-sha256"],
        "ExposeHeaders": ["ETag"],
        "MaxAgeSeconds": 3600,
    }


def _error(err: ClientError) -> StorageError:
    info = err.response.get("Error", {})
    return StorageError(str(info.get("Code", "Unknown")), str(info.get("Message", "")))
