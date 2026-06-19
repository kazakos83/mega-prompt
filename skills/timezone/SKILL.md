# Timezone skill

Report the current date and time in any timezone, and convert times between
zones. Use this whenever the user asks "what time is it", "what's the date",
or anything involving a specific timezone — never guess the time from memory.

## When to use

- "What's the current time?" → return the local time.
- "What time is it in Tokyo?" → return the time in the requested zone.
- "What's 3pm PT in London?" → convert between zones.

## How to use

Run the helper script with an optional IANA timezone name:

    node skills/timezone/scripts/now.mjs                 # system local time
    node skills/timezone/scripts/now.mjs Asia/Tokyo      # time in Tokyo
    node skills/timezone/scripts/now.mjs Europe/London   # time in London

It prints an ISO timestamp plus a human-readable line. If the timezone is
invalid it prints an error and exits non-zero.

## References

IANA timezone database names (e.g. America/New_York, Europe/Paris, UTC).
