// A node:test reporter for CI: each failed test as a GitHub error annotation, so what failed can be read from
// the run's summary (and its check run) without opening the log.
const escaped = (text) => String(text).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

export default async function* annotate(source) {
  for await (const event of source) {
    if (event.type !== "test:fail") continue;
    const error = event.data.details && event.data.details.error;
    if (error && error.failureType === "subtestsFailed") continue; // its subtests say why
    const why = (error && ((error.cause && error.cause.message) || error.message)) || "failed";
    const title = escaped(event.data.name).replace(/,/g, "%2C").replace(/:/g, "%3A").slice(0, 200);
    yield `::error title=${title}::${escaped(why).slice(0, 4000)}\n`;
  }
}
