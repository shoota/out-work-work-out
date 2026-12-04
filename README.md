# workout

A Claude Code mod that tells you to work out. After a set interval, every running session shows `Go work out! (run /workout-done when you're done)`.

It requires Claude Code v2.1.287 or later, and does nothing in non-interactive runs such as `claude -p`.

## Installation

Run this at the Claude Code prompt:

```
/plugin install workout --marketplace shoota/out-work-work-out
```

Answer `y` to add the marketplace, then choose the user scope so that every session loads the mod. Restart any other sessions that were already open before the installation.

If you are editing a local copy, point `--marketplace` at that folder instead. To try the mod without installing it, start Claude Code with `claude --plugin-dir /path/to/out-work-work-out`.

## Usage

| Command | Description |
|---|---|
| `/workout-done [note]` | Report a workout, record it, and reset the timer |
| `/workout-log` | Show the 10 most recent records |

## Configuration

You can change these settings in `/config`. After changing them, restart your other open sessions.

| Setting | Default | Description |
|---|---|---|
| Workout interval (minutes) | `60` | Minutes from the start of the timer until the first notification |
| Workout message | `Go work out!` | Text of the status line and the first notification. A blank value uses the default |

The `(run /workout-done when you're done)` hint after the status line message and the two follow-up notifications cannot be changed.

## Behavior

- The timer starts when you open a session while no other session is running, and all sessions share it.
- When the interval has passed, the mod shows the message and sends a notification. Without a report, it notifies again 15 and 30 minutes later, then sends no more notifications.
- The message stays until you report a workout or the timer resets.
- The timer resets if all sessions stay closed, or the computer sleeps, for more than 5 minutes. If you reopen a session within 5 minutes, the timer continues.
- Changes can take up to 30 seconds to reach other sessions.
- Up to 1,000 records are kept locally, in the mod's own storage under the Claude Code configuration directory. They are not sent to any external service.

## Development

```
claude plugin validate .
claude plugin test .
```

## License

[MIT](LICENSE)
