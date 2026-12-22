/**
 * Deterministic per-user accent color shared by the presence strip and the
 * remote-cursor overlay so one user reads the same in both places.
 */
export const USER_COLORS = [
  "#3aa9ff", "#ff6b6b", "#51cf66", "#fcc419", "#cc5de8",
  "#20c997", "#ff922b", "#748ffc", "#f06595", "#38d9a9"
];

export function userColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = ((hash << 5) - hash) + userId.charCodeAt(i);
    hash |= 0;
  }
  return USER_COLORS[Math.abs(hash) % USER_COLORS.length];
}
