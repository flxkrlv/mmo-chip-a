import { useOnlineUsers } from "../../state/onlineUsers";
import { userColor } from "../../lib/userColor";

/**
 * Compact presence strip: one dot + name per online user, colored by the
 * same hash the remote-cursor overlay uses. No avatars, profiles or admin.
 */
export function OnlineUsersPanel() {
  const users = useOnlineUsers((s) => s.users);

  if (users.length === 0) return null;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "0 4px",
        minWidth: 0
      }}
    >
      {users.map((user) => {
        const color = userColor(user.userId);
        return (
          <span
            key={user.userId}
            title={
              `${user.username} (${user.userId.slice(0, 8)})${user.dieId ? ` — on ${user.dieId.slice(0, 8)}…` : ""}${user.tool ? ` (${user.tool})` : ""}`
            }
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              minWidth: 0,
              maxWidth: 110,
              fontSize: 11,
              color: "var(--ink2)",
              cursor: "default",
              flexShrink: 1
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: color,
                flexShrink: 0
              }}
            />
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
              }}
            >
              {user.username}
            </span>
          </span>
        );
      })}
    </div>
  );
}
