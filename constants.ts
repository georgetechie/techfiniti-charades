

// Class names are written out in full so Tailwind generates them (see CLAUDE.md)
export const TEAM_COLORS = [
  { name: 'Red', hex: 'bg-red-500', text: 'text-red-500', border: 'border-red-400' },
  { name: 'Blue', hex: 'bg-blue-500', text: 'text-blue-500', border: 'border-blue-400' },
  { name: 'Green', hex: 'bg-green-500', text: 'text-green-500', border: 'border-green-400' },
  { name: 'Yellow', hex: 'bg-yellow-500', text: 'text-yellow-500', border: 'border-yellow-400' },
  { name: 'Purple', hex: 'bg-purple-500', text: 'text-purple-500', border: 'border-purple-400' },
  { name: 'Orange', hex: 'bg-orange-500', text: 'text-orange-500', border: 'border-orange-400' },
  { name: 'Teal', hex: 'bg-teal-500', text: 'text-teal-500', border: 'border-teal-400' },
  { name: 'Pink', hex: 'bg-pink-500', text: 'text-pink-500', border: 'border-pink-400' },
  { name: 'Cyan', hex: 'bg-cyan-500', text: 'text-cyan-500', border: 'border-cyan-400' },
  { name: 'Lime', hex: 'bg-lime-500', text: 'text-lime-500', border: 'border-lime-400' },
];

// Border class for a team's stored color class (e.g. 'bg-red-500' -> 'border-red-400')
export const teamBorderClass = (color: string): string =>
  TEAM_COLORS.find(c => c.hex === color)?.border ?? 'border-white/10';

export const CATEGORIES = [
  'Random',
  'Movies',
  'TV Shows',
  'Actions',
  'Animals',
  'Objects',
  'Famous People',
  'Books',
  'Phrases',
  'Bible',
];

export const AVATAR_STYLES = [
  'adventurer',
  'avataaars',
  'big-ears',
  'bottts', 
  'fun-emoji',
  'lorelei', 
  'micah', 
  'miniavs', 
  'notionists', 
  'open-peeps', 
  'personas', 
  'thumbs'
];

export const INITIAL_ROUND_TIME = 60;
export const DEFAULT_POINTS_TO_WIN = 10;
export const MAX_TEAMS = 10;
export const ROOM_CODE_LENGTH = 8;
