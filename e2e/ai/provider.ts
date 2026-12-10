/**
 * A stand-in OpenAI-compatible AI provider for the e2e stack (compose.e2e.yml). It reads the field
 * list QuackUI sends and answers with a fixed plan for the Retail model: first a plan naming a field
 * that doesn't exist (so the repair path runs), then a valid one. "weather" is unanswerable.
 */
type Message = { role: string; content: string };
type Field = { id: string; label: string; role: string; table: string; aggregation: string };

const port = Number(process.env.PORT ?? 9100);

/** The field lines of the catalog: `- id | label | role | kind | table | folder | aggregation`. */
function fieldsOf(text: string): Field[] {
  return text.split("\n").flatMap((line) => {
    if (!line.startsWith("- ")) return [];
    const parts = line.slice(2).split(" | ");
    if (parts.length < 6) return [];
    const [id = "", label = "", role = "", , table = "", , aggregation = ""] = parts;
    return [{ id, label, role, table, aggregation }];
  });
}

function find(fields: Field[], role: string, label: RegExp, table?: RegExp): Field | undefined {
  return (
    fields.find(
      (f) =>
        f.role === role &&
        label.test(f.label) &&
        (!table || table.test(f.table)) &&
        (role !== "measure" || f.aggregation === "sum"),
    ) ?? fields.find((f) => f.role === role && label.test(f.label))
  );
}

function plan(messages: Message[]) {
  const first = messages.find((m) => m.role === "user")?.content ?? "";
  const question = /Question: (.*)$/s.exec(first)?.[1]?.toLowerCase() ?? "";
  if (question.includes("weather"))
    return {
      answerable: false,
      reason: "This model has nothing about the weather",
      title: "",
      explanation: "",
      visual: "table",
      rows: [],
      columns: [],
      measures: [],
      filters: [],
      sort: [],
      calculations: [],
    };
  const fields = fieldsOf(first);
  const category = find(fields, "dimension", /^category$/i);
  const net = find(fields, "measure", /^net amount/i);
  const quantity = find(fields, "measure", /^quantity/i);
  const repaired = messages.some(
    (m) => m.role === "user" && m.content.startsWith("That plan has problems"),
  );
  return {
    answerable: true,
    title: "Net amount by category",
    explanation: "Net sales for each product category that sold anything.",
    visual: "table",
    rows: [category?.id],
    columns: [],
    // The first answer names a field the model doesn't have, so QuackUI sends it back.
    measures: [repaired ? net?.id : "m:retail.main.sales.nope.sum", "calc:net_per_unit"],
    filters: [{ field: net?.id, op: "gt", values: [0] }],
    sort: [{ field: net?.id, dir: "desc" }],
    calculations: [
      {
        key: "net_per_unit",
        label: "Net per unit",
        role: "measure",
        formula: `[${net?.id}] / [${quantity?.id}]`,
      },
    ],
  };
}

Bun.serve({
  port,
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      const body = (await req.json()) as { messages: Message[] };
      const answer = plan(body.messages);
      return Response.json({
        id: "chatcmpl-e2e",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(answer) } }],
      });
    }
    return new Response("Not found", { status: 404 });
  },
});
console.log(`stand-in AI provider on :${port}`);
