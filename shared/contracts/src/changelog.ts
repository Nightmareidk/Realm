/**
 * What changed in each version of Realm, newest first. One list for everyone:
 * - the app shows the new entries' highlights once, right after an update;
 * - Settings › What's new (app and website) lists every version;
 * - the website's /changelog page shows every section in full.
 *
 * To ship an update: raise "version" in frontend/app/app.json, then add an entry at the TOP with
 * that same version and today's date. Keep the words simple. Highlights are short lines that fit
 * on a phone card (2 to 5 of them); the sections are the full story for the website.
 */
export interface ChangelogEntry {
  /** The app's version, exactly as in frontend/app/app.json ("0.2.0"). */
  version: string;
  /** When it came out, as YYYY-MM-DD. */
  date: string;
  title: string;
  /** For the "What's new" card in the app: short, most important first. */
  highlights: string[];
  /** The whole story, for the website's /changelog page. */
  sections: { heading: string; items: string[] }[];
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  {
    version: "0.1.9",
    date: "2026-12-23",
    title: "Send feedback without leaving Realm",
    highlights: [
      "Write to us from Settings: a child safety concern, a problem or an idea.",
      "Child safety concerns go to the top of our list.",
    ],
    sections: [
      {
        heading: "Safety and feedback",
        items: [
          "Settings has a new Send feedback page, in the app and on the website. Pick what it's about, write your message and send it.",
          "Our child safety standards are now linked in the app's Settings, under About.",
        ],
      },
    ],
  },
  {
    version: "0.1.8",
    date: "2026-12-22",
    title: "Songs stop when you leave, and every code is 4 digits",
    highlights: [
      "A post's song stops when you go to another screen or leave the app.",
      "The code that confirms your email now has 4 digits, like the sign-in code.",
    ],
    sections: [
      {
        heading: "Music",
        items: [
          "A song playing from a post stops when you open Search, Settings or another screen, and when Realm goes to the background or is closed.",
          "Songs you choose in Music still keep playing while you look around, with the controls on your lock screen.",
        ],
      },
      {
        heading: "Your account",
        items: [
          "Every code we email you (signing in, confirming your email) now has 4 digits, and the app and website say so everywhere.",
        ],
      },
    ],
  },
  {
    version: "0.1.7",
    date: "2026-12-16",
    title: "No passwords in the app",
    highlights: [
      "New accounts don't need a password. You sign in with a code we email you.",
      "Big steps, like deleting your account, are confirmed with an emailed code too.",
    ],
    sections: [
      {
        heading: "Signing in and your account",
        items: [
          "Signing up in the app no longer asks for a password.",
          "Deleting your account, taking a break, turning off two-step sign-in and setting up a new phone for encrypted chats are confirmed with a 4-digit code sent to your email.",
        ],
      },
    ],
  },
  {
    version: "0.1.6",
    date: "2026-12-12",
    title: "Realm Helper, a new icon and sign-in by email code",
    highlights: [
      "Realm Helper is now a chat at the top of Messages. Tell it what to say and it writes the message.",
      "Realm has a new icon: a moon on a sunset.",
      "You sign in with a 4-digit code we email you. No password to type.",
    ],
    sections: [
      {
        heading: "Signing in",
        items: [
          "On the app and the website you sign in with a 4-digit code sent to your email. It works once, for 10 minutes.",
          "You still choose a password when you sign up. It confirms big steps, like deleting your account.",
        ],
      },
      {
        heading: "Realm Helper",
        items: [
          "The message helper is now Realm Helper, an AI chatbot pinned at the top of your chats in the app.",
          "Chat with it like with a friend: tap an idea or type what you want to say, and it writes the message for you to copy. It's marked AI, and every answer can be reported.",
        ],
      },
      {
        heading: "Look",
        items: ["A new app icon: a crescent moon on a sunset."],
      },
    ],
  },
  {
    version: "0.1.5",
    date: "2026-12-10",
    title: "A new look for making things",
    highlights: [
      "The Create screen is new, and picking the part of a song is smooth.",
      "Disappearing messages: swipe up in a chat and choose how long messages last.",
      "Your banner sits behind your name, and your Note shows as a bubble on your profile.",
      "The message helper tells you what it sends and asks first. You can turn it off any time.",
      "The privacy policy and terms are in Settings, under About, and on the sign-in screen.",
    ],
    sections: [
      {
        heading: "Create and profile",
        items: [
          "The Create screen has a new look.",
          "Dragging to choose the part of a song is smooth.",
          "Your profile banner sits behind your picture and name, and your Note is a thought bubble on it.",
        ],
      },
      {
        heading: "Messages",
        items: [
          "Swipe up in a chat to make new messages disappear by themselves. You pick how long they last, from 5 minutes to 30 days, and it's for everyone in the chat.",
          "Every chat has its own settings now: tap the three dots at the top.",
          "Only the people in a chat can open it. If someone reports a message, Realm's safety team sees that message and nothing else.",
        ],
      },
      {
        heading: "Keeping Realm safe",
        items: [
          "If you break a rule, you can get a warning that says what it was about.",
          "If an account is banned, the sign-in screen says why and for how long, and you can ask us to look again.",
        ],
      },
      {
        heading: "Message helper",
        items: [
          "Before your first message, the helper shows what goes to Groq, the AI service, and asks for your permission.",
          "To look again or turn it off, tap Details under the box.",
        ],
      },
      {
        heading: "Privacy",
        items: [
          "Settings has an About section with the privacy policy and the terms. The sign-in screen links to both.",
          "The privacy policy names the AI model the helper uses now.",
        ],
      },
      {
        heading: "Search",
        items: ["The Boards preview is gone from Search until Boards are ready."],
      },
    ],
  },
  {
    version: "0.1.4",
    date: "2026-12-05",
    title: "A message helper, and Stories you can delete",
    highlights: [
      "New: the message helper. Tap the sparkle in Messages, say what you want to say, and AI writes it for you.",
      "Signing in now sends a 4-digit code to your email by default. Your password still works too.",
      "Your Story has a clear Delete button now. The Story stops the moment you touch it.",
      "Your Archive has your Stories, from every day. Open one to watch or delete it.",
      "Clips say so when a video is loading or didn't load, with a Try again button.",
    ],
    sections: [
      {
        heading: "Message helper",
        items: [
          'In Messages, tap the sparkle next to New message. Say what you want to say, like "ask the group to move the meeting to Friday, politely", and the helper writes a message you can copy into any chat.',
          'It uses AI. It only sees what you type on its screen, never your chats, and nothing you type is kept. Every answer is marked "AI answer".',
          "You can use it 20 times a day. If an answer is wrong or rude, tap Report and say why.",
        ],
      },
      {
        heading: "Stories",
        items: [
          "On your own Story, Delete sits at the bottom right, next to who watched. The Story pauses as soon as your finger lands on it, so it can't move on while you choose.",
          "A tap near the buttons at the bottom no longer skips to the next Story.",
          "Your profile's Archive opens on your Stories: every one you shared, with its day, and \"Up now\" while it's still showing. Only you can see them. Open one to watch it or delete it.",
          "On the website you can delete your Story too, and your Archive shows your Stories the same way.",
        ],
      },
      {
        heading: "Clips",
        items: [
          "While a Clip loads you see a spinner, and if it doesn't load you see why, with a Try again button, instead of a black screen.",
          "Videos in Clips and Stories can no longer stay black on some Android phones.",
        ],
      },
    ],
  },
  {
    version: "0.1.3",
    date: "2026-11-22",
    title: "Videos in posts",
    highlights: [
      "Put videos in a post, mixed with photos. In Home they play by themselves, with the sound off.",
      "Tap the speaker on a video to hear it. The sound stays on for the next video until you turn it off.",
      "Wide and square photos show whole, with black above and below, instead of being cut.",
      "Home is for posts now. Clips have their own tab.",
    ],
    sections: [
      {
        heading: "Posts",
        items: [
          "A post takes up to 10 photos and videos, in any order. Videos can be up to 60 seconds; a longer one opens in the trimmer.",
          "Every post sits in the same tall frame (4:5). A tall photo or video fills it; a wide or square one shows whole, with black above and below.",
        ],
      },
      {
        heading: "Home",
        items: [
          "The video in the post on your screen plays by itself, muted and on a loop, and stops when you scroll past it or leave.",
          "Clips no longer show up in Home. They stay in the Clips tab and on profiles.",
        ],
      },
    ],
  },
  {
    version: "0.1.2",
    date: "2026-11-21",
    title: "Edit photos and trim videos",
    highlights: [
      "Edit a photo before you share it: cut it to a shape, turn it or mirror it.",
      "Trim a video: drag the ends to keep just the part you want.",
      "A video that's too long or too big now opens in the trimmer instead of being turned away.",
    ],
    sections: [
      {
        heading: "Photos",
        items: [
          "Tap Edit on a photo in a new post, or Edit on a photo Story.",
          "Cut it to a shape: Original, Square, 4:5 (as posts show in the feed), 9:16 (a full Story) or 16:9. Drag to move it in the frame; pinch or double-tap to zoom.",
          "Turn it a quarter at a time, or mirror it. Reset puts it back.",
          "Your photo in the gallery is never changed: Realm saves an edited copy.",
        ],
      },
      {
        heading: "Videos",
        items: [
          "Tap Trim on a Clip or a video Story. Drag either end of the strip, or drag the chosen part along it; the video plays just that part.",
          "Trimming happens on your phone and keeps the video's quality. It starts on the nearest whole picture, so it can begin a moment early.",
          "Videos over 60 seconds or 100 MB open in the trimmer with the part that fits already chosen.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "A Clip in Home now plays when you open it, with the usual play, pause and full screen controls.",
        ],
      },
    ],
  },
  {
    version: "0.1.1",
    date: "2026-11-21",
    title: "Faster, and photos and videos post again",
    highlights: [
      "Photos, videos, Stories and Clips upload again, with a progress count while they go.",
      "Screens, buttons and chats answer much faster.",
      "Sideways (landscape) videos show whole, with a button to watch them full screen.",
      'The "No messages yet" line in a new chat is no longer back to front.',
    ],
    sections: [
      {
        heading: "Fixed",
        items: [
          "Uploads from the Android app were turned away, so nothing you picked could be posted. They work again.",
          "The chat screen showed its empty-chat line mirrored on Android.",
          "Landscape videos were cut down to fill the tall screen. Now they show whole in Clips, Stories and while you make a post, and you can turn your phone to watch them full screen.",
          "The weekly music recap could fail to load.",
        ],
      },
      {
        heading: "Faster",
        items: [
          "Realm's database moved onto the same server as the app, so screens and buttons answer in a blink instead of almost a second.",
          "A copy of everything is saved every night.",
        ],
      },
    ],
  },
  {
    version: "0.1.0",
    date: "2026-11-20",
    title: "The first Realm beta",
    highlights: [
      "Share photos, Stories and Clips, and chat with your friends.",
      "Notifications for messages, likes, comments and new followers, with a switch for each.",
      "Share a place in a chat, found on a free map.",
      "Make Realm yours: three looks, eight colour sets and themes people made.",
      "Stuck? Ask Realm in Settings answers quick questions.",
    ],
    sections: [
      {
        heading: "Posts, Stories and Clips",
        items: [
          "Post photos, or words on their own. Add a song, a poll or a quote of someone else's post.",
          "Stories last a day. Share them with everyone or only your Close Friends.",
          "Clips are short videos you scroll through one at a time.",
          "Time capsules: write a post that only opens on the date you choose.",
        ],
      },
      {
        heading: "Messages and Spaces",
        items: [
          "Chats and group chats, with photos, voice messages, reactions and replies.",
          "Spaces are places for a group, with their own rooms. Invite people with a link.",
          "Share a place in any chat. Search for it or pick it on the map. It's sent once, as a card, and never tracks you.",
          "Voice rooms in Spaces work on the website for now.",
        ],
      },
      {
        heading: "Music",
        items: [
          "A free music library to play while you look around, even with the screen off.",
          "Put a song on a post or a Story, and see what your friends are listening to.",
        ],
      },
      {
        heading: "Your look",
        items: [
          "Three looks: Now Playing (the default), Wristband and Plain and clear.",
          "Eight colour sets and a choice of fonts, picked separately.",
          "Make your own theme in the studio, or use one someone else made.",
        ],
      },
      {
        heading: "Notifications",
        items: [
          "Your phone or browser tells you about messages, likes, comments, mentions and new followers while you're away.",
          "Settings › Notifications has a switch for each kind, and Pause all.",
          "Tap a notification to open the chat, post or profile it's about.",
        ],
      },
      {
        heading: "Help and safety",
        items: [
          "A short tour the first time you open the app. Take it again from Settings.",
          "Ask Realm in Settings answers quick questions about using Realm.",
          "Private accounts, blocking, muting, reporting and two-step sign-in.",
          "Take a break, or delete your account, any time.",
          "Messages are not end-to-end encrypted yet. Realm will say clearly when they are.",
        ],
      },
    ],
  },
];

/** The id of a version's part of the /changelog page: "v0-1-0". */
export const changelogAnchor = (version: string) => `v${version.replaceAll(".", "-")}`;

/** Compares "0.10.2" with "0.9.0" number by number: below 0 means a is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The entries someone hasn't seen: newer than what they last saw, up to this version. */
export function changesSince(seen: string, current: string): ChangelogEntry[] {
  return CHANGELOG.filter(
    (e) => compareVersions(e.version, seen) > 0 && compareVersions(e.version, current) <= 0,
  );
}
