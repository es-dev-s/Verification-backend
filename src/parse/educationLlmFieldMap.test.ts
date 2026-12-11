/**
 * Ordinary text transcripts must stay on the LLM read with a mapped field of
 * study. Only a failed call (after its one retry) or unparseable JSON uses the
 * heuristics; a missing or unmappable field never does.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { resetGroqKeyCooldowns, type GroqKey } from "../lib/groqClient.js";
import { deriveAwardDetails, studyFieldSuggestion } from "../assess/awardDetails.js";
import { matchStudyFieldText } from "../assess/fieldOfStudyList.js";
import { evaluateGate1 } from "../assess/gate1.js";
import { educationMultiExtractSchema } from "./schemas.js";
import { readLevelEducation } from "./levelEducationRead.js";
import type { LabeledLevelDoc } from "./levelSources.js";

const KEYS: GroqKey[] = [
  { name: "GROQ_API_KEY_1", value: "k1" },
  { name: "GROQ_API_KEY_2", value: "k2" },
];

function groqOk(content: unknown): Response {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: text } }] }), {
    status: 200,
  });
}

const dailyLimit = (key: string) =>
  new Response(
    JSON.stringify({
      error: { message: `Rate limit reached for model \`openai/gpt-oss-120b\` on tokens per day (TPD): Limit 200000, Used 199990 (${key})` },
    }),
    { status: 429 },
  );

function scripted(responses: Array<() => Response>) {
  const authKeys: string[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    authKeys.push(String((init?.headers as Record<string, string>)?.Authorization ?? "").replace("Bearer ", ""));
    const next = responses[authKeys.length - 1];
    if (!next) throw new Error("unexpected extra Groq call");
    return next();
  }) as typeof fetch;
  return { fetchImpl, authKeys };
}

function doc(documentId: string, text: string): LabeledLevelDoc {
  return { documentId, documentType: "TRANSCRIPT", text };
}

async function read(labeled: LabeledLevelDoc[], responses: Array<() => Response>) {
  const s = scripted(responses);
  const out = await readLevelEducation({
    labeled,
    degreeLevel: "bachelor",
    prompt: "p",
    systemPrompt: "s",
    keys: KEYS,
    retryDelayMs: 0,
    fetchImpl: s.fetchImpl,
    sleep: async () => {},
  });
  const title = out.sources[0]?.extract.degreeTitle ?? null;
  const details = deriveAwardDetails({ degreeLevel: "bachelor", title, texts: labeled.map((d) => d.text) });
  return { out, title, field: studyFieldSuggestion(details.fieldOfStudy), keysCalled: s.authKeys };
}

const MECHATRONICS = doc(
  "doc-mech",
  [
    "NATIONAL UNIVERSITY OF SCIENCES AND TECHNOLOGY, ISLAMABAD",
    "TRANSCRIPT OF ACADEMIC RECORD",
    "Name: Ayesha Example   Registration No: 2016-NUST-BEMTS-001",
    "Degree: Bachelor of Engineering in Mechatronics Engineering",
    "Semester 1 ... Semester 8",
    "CGPA 3.41 / 4.00",
  ].join("\n"),
);

const ELECTRONICS = doc(
  "doc-elec",
  [
    "UNIVERSITY OF MORATUWA, SRI LANKA",
    "ACADEMIC TRANSCRIPT",
    "Programme: Bachelor of Science of Engineering Honours in Electronics Engineering",
    "Level 1 ... Level 4",
  ].join("\n"),
);

const BS_CS = doc(
  "doc-cs",
  [
    "FAST NATIONAL UNIVERSITY OF COMPUTER AND EMERGING SCIENCES, LAHORE",
    "Transcript",
    "Degree Program: BS CS",
    "Fall 2017 ... Spring 2021",
  ].join("\n"),
);

describe("education read stays on the LLM with a mapped field", () => {
  beforeEach(() => resetGroqKeyCooldowns());

  it("Mechatronics: numbers, lower-case documentType and a missing statedDuration do not reject the read", async () => {
    const r = await read(
      [MECHATRONICS],
      [
        () =>
          groqOk({
            sources: [
              {
                documentId: "doc-mech",
                documentType: "transcript",
                degreeTitle: "Bachelor of Engineering in Mechatronics Engineering",
                institution: "National University of Sciences and Technology",
                country: "Pakistan",
                start: 2016,
                end: 2020,
              },
            ],
          }),
      ],
    );
    assert.equal(r.out.meta.source, "llm");
    assert.equal(r.out.fallback, false);
    assert.equal(r.out.meta.rejectReason, null);
    assert.equal(r.title, "Bachelor of Engineering in Mechatronics Engineering");
    assert.deepEqual(r.field && { id: r.field.id, label: r.field.label }, { id: "mechatronics", label: "Mechatronics" });
  });

  it("Electronics: an answer without the sources wrapper or documentId is still the LLM read", async () => {
    const r = await read(
      [ELECTRONICS],
      [
        () =>
          groqOk({
            degreeTitle: "Bachelor of Science of Engineering Honours in Electronics Engineering",
            institution: "University of Moratuwa",
            country: "Sri Lanka",
          }),
      ],
    );
    assert.equal(r.out.meta.source, "llm");
    assert.equal(r.out.fallback, false);
    assert.equal(r.field?.id, "electronics");
    assert.equal(r.field?.label, "Electronics");
  });

  it("BS CS: maps to Computer Science and Gate 1 routes it to NON_ENGINEERING_DEGREE without Others", async () => {
    const r = await read(
      [BS_CS],
      [
        () =>
          groqOk({
            sources: [{ documentId: "doc-cs", documentType: "TRANSCRIPT", degreeTitle: "BS CS", institution: "FAST-NUCES" }],
          }),
      ],
    );
    assert.equal(r.out.meta.source, "llm");
    assert.equal(r.field?.id, "computer_science");
    assert.equal(r.field?.label, "Computer Science");
    const g = evaluateGate1({
      qualifications: [
        {
          level: "bachelor",
          title: "Bachelor of Science in Computer Science",
          fieldOfStudy: r.field!.label,
          fieldOfStudyId: r.field!.id,
          countedYearsOverride: 4,
        },
      ],
      rows: [],
    });
    assert.equal(g.result, "manual_review");
    assert.equal(g.businessDegree?.reasonCode, "NON_ENGINEERING_DEGREE");
    assert.equal(g.businessDegree?.reasonCategory, "Computer Science");
    assert.equal(g.fieldNotListed ?? null, null);
    assert.match(g.reason, /Non-engineering degree \(Computer Science\)/i);
  });

  it("an unknown field → Others with the printed field text, still the LLM read", async () => {
    const r = await read(
      [doc("doc-x", "Degree: Bachelor of Engineering in Marine Technology Systems")],
      [
        () =>
          groqOk({
            sources: [
              { documentId: "doc-x", documentType: "TRANSCRIPT", degreeTitle: "Bachelor of Engineering in Marine Technology Systems" },
            ],
          }),
      ],
    );
    assert.equal(r.out.meta.source, "llm");
    assert.deepEqual(r.field && { id: r.field.id, label: r.field.label }, {
      id: "others",
      label: "Marine Technology Systems",
    });
  });

  it("an answer with every field empty stays the LLM read (no heuristic label)", async () => {
    const r = await read(
      [doc("doc-e", "Some page header without an award line")],
      [() => groqOk({ sources: [{ documentId: "doc-e", documentType: "TRANSCRIPT" }] })],
    );
    assert.equal(r.out.meta.source, "llm");
    assert.equal(r.out.fallback, false);
  });
});

describe("only a failed call or unparseable JSON uses the heuristics", () => {
  beforeEach(() => resetGroqKeyCooldowns());

  it("daily limit on key 1 → the one retry goes to key 2 and the read stays LLM", async () => {
    const r = await read(
      [MECHATRONICS],
      [
        () => dailyLimit("GROQ_API_KEY_1"),
        () =>
          groqOk({
            sources: [
              { documentId: "doc-mech", documentType: "TRANSCRIPT", degreeTitle: "Bachelor of Engineering in Mechatronics Engineering" },
            ],
          }),
      ],
    );
    assert.deepEqual(r.keysCalled, ["k1", "k2"]);
    assert.equal(r.out.meta.source, "llm-retry");
    assert.equal(r.out.fallback, false);
    assert.equal(r.out.geminiMeta.keyUsed, "GROQ_API_KEY_2");
    assert.equal(r.field?.id, "mechatronics");
  });

  it("a key that hit its daily limit is tried last on the next read", async () => {
    await read([MECHATRONICS], [() => dailyLimit("GROQ_API_KEY_1"), () => groqOk({ sources: [] })]);
    const r = await read([ELECTRONICS], [() => groqOk({ degreeTitle: "Bachelor of Science in Electronics Engineering" })]);
    assert.deepEqual(r.keysCalled, ["k2"]);
    assert.equal(r.out.meta.source, "llm");
  });

  it("failed after the one retry → heuristic, with the reason recorded", async () => {
    const r = await read([MECHATRONICS], [() => dailyLimit("GROQ_API_KEY_1"), () => dailyLimit("GROQ_API_KEY_2")]);
    assert.equal(r.keysCalled.length, 2);
    assert.equal(r.out.meta.source, "heuristic");
    assert.equal(r.out.fallback, true);
    assert.match(r.out.meta.rejectReason ?? "", /rate limited on GROQ_API_KEY_2/i);
  });

  it("unparseable JSON → heuristic at once, no retry", async () => {
    const r = await read([MECHATRONICS], [() => groqOk("Sure! Here is the degree: {degreeTitle: Mechatronics")]);
    assert.equal(r.keysCalled.length, 1);
    assert.equal(r.out.meta.source, "heuristic");
    assert.match(r.out.meta.rejectReason ?? "", /Invalid JSON/i);
  });
});

describe("lenient education schema", () => {
  it("coerces numbers, nulls missing keys, normalises documentType and skips junk sources", () => {
    const parsed = educationMultiExtractSchema.parse({
      sources: [{ documentId: 7, documentType: " certificate ", degreeTitle: "  ", start: 2018, end: "n/a" }, "junk"],
    });
    assert.equal(parsed.sources.length, 1);
    const s = parsed.sources[0]!;
    assert.equal(s.documentId, "7");
    assert.equal(s.documentType, "CERTIFICATE");
    assert.equal(s.degreeTitle, null);
    assert.equal(s.institution, null);
    assert.equal(s.start, "2018");
    assert.equal(s.end, null);
    assert.equal(s.multipleBachelors, false);
  });
});

describe("field-of-study mapping (alias table + normalised match)", () => {
  const cases: Array<[string, string | null]> = [
    ["Electronics Engineering", "electronics"],
    ["Electronic Engineering", "electronics"],
    ["Mechatronics Engineering", "mechatronics"],
    ["Mechatronic Engg.", "mechatronics"],
    ["BS CS", "computer_science"],
    ["BSCS", "computer_science"],
    ["Computer Science", "computer_science"],
    ["IT", "information_technology"],
    ["Information Technology", "information_technology"],
    ["Electrical", "electrical"],
    ["Electrical Engineering", "electrical"],
    ["Electrical & Electronic Engineering", "electrical_electronics"],
    ["Electrical and Electronics", "electrical_electronics"],
    ["Mechanical Engineering", "mechanical"],
    ["Chemical Engineering", "chemical"],
    ["Computer Engineering", "computer_engineering"],
    ["Computer Science and Engineering", "computer_engineering"],
    ["Engineering Management", null],
    ["Engineering", null],
  ];
  for (const [text, id] of cases) {
    it(`${JSON.stringify(text)} → ${id ?? "no list entry"}`, () => {
      assert.equal(matchStudyFieldText(text)?.id ?? null, id);
    });
  }

  it("never defaults to Electrical & Electronics; unmatched text → Others + raw text", () => {
    assert.deepEqual(
      (({ id, label }) => ({ id, label }))(studyFieldSuggestion("Software Engineering")!),
      { id: "others", label: "Software Engineering" },
    );
    assert.equal(studyFieldSuggestion("Electronics")?.id, "electronics");
    assert.equal(studyFieldSuggestion(null), null);
  });

  it("Software and Computer Engineering stay on the engineering path", () => {
    for (const [title, fieldOfStudy, fieldOfStudyId] of [
      ["Bachelor of Engineering in Software Engineering", "Software Engineering", "others"],
      ["Bachelor of Engineering in Computer Engineering", "Computer Engineering", "computer_engineering"],
    ] as const) {
      const g = evaluateGate1({
        qualifications: [{ level: "bachelor", title, fieldOfStudy, fieldOfStudyId, countedYearsOverride: 4 }],
        rows: [],
      });
      assert.equal(g.businessDegree ?? null, null, title);
    }
  });
});
