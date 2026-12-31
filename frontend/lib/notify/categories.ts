import type { NotificationCategory } from '@/lib/api/types'

/** What each notification category means, in Settings and in the email preference centre. */
export const CATEGORY_LABELS: Record<NotificationCategory, { label: string; description: string }> =
  {
    party_invites: {
      label: 'Watch party invites',
      description: 'When someone invites you to a party.',
    },
    party_reminders: {
      label: 'Party reminders',
      description: '10 minutes before a party, and when it goes live.',
    },
    new_episodes: {
      label: 'New on your list',
      description: 'New episodes and releases for titles on your list.',
    },
    replies_mentions: {
      label: 'Replies and mentions',
      description: 'In circles, groups and parties.',
    },
    requests: {
      label: 'Films you asked for',
      description: 'When a film you requested arrives.',
    },
    studio: {
      label: 'Submitting films',
      description: 'What the Studio decides about your application and your titles.',
    },
    groups: {
      label: 'Group posts',
      description: 'New posts in your groups, counted per group.',
    },
    weekly_picks: {
      label: 'Picked for you',
      description: 'A weekly email with picks. Email only.',
    },
  }
