#!/usr/bin/env node
// Print the current time, optionally in a given IANA timezone.
// Usage: node now.mjs [Area/City]

const tz = process.argv[2];

try {
  const now = new Date();
  const opts = {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  };
  if (tz) opts.timeZone = tz;

  const human = new Intl.DateTimeFormat("en-US", opts).format(now);
  console.log(`ISO (UTC): ${now.toISOString()}`);
  console.log(`${tz ?? "Local"}: ${human}`);
} catch (err) {
  console.error(`Invalid timezone "${tz}": ${err.message}`);
  process.exit(1);
}
