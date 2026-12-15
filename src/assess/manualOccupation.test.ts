import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { riskGateBlockReason } from "../risk/runRisk.js";
import { assessExtractedSubjects } from "./assessCase.js";
import {
  applyManualSelection,
  listManualOccupationOptions,
  MANUAL_ANZSCO_FIELD,
  manualSelectionFrom,
  occupationSelectionHistoryFrom,
  resolveManualOccupation,
  type ManualAnzscoState,
} from "./manualOccupation.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import type { ExtractedSubjectRow, Gate1Decision } from "./schemas.js";
import { resolveSubjects } from "./transcriptData.js";

function sub(name: string): ExtractedSubjectRow {
  return {
    name,
    code: null,
    credits: null,
    grade: null,
    yearOrSemester: null,
    qualification: "bachelor",
    sourceSnippet: null,
    isRepeat: false,
  };
}

const ENG = [
  "Engineering Mathematics I",
  "Engineering Physics",
  "Engineering Mechanics",
  "Engineering Drawing",
  "Thermodynamics",
  "Fluid Mechanics",
  "Strength of Materials",
  "Machine Design",
  "Heat Transfer",
  "Manufacturing Processes",
  "Control Systems",
  "Final Year Project",
].map(sub);

/** Gate 1 = manual review (bridging / lateral-entry title). */
const MANUAL_REVIEW: QualificationInfo[] = [
  // Part-time study is a Gate 1 manual-review flag (lateral-entry titles now
  // go through the lateral-entry check instead of manual review).
  { level: "bachelor", title: "Bachelor of Engineering (Mechanical) (Part-time)", countedYearsOverride: 4 },
];
const OPEN: QualificationInfo[] = [
  { level: "bachelor", title: "Bachelor of Engineering (Mechanical)", countedYearsOverride: 4 },
];

describe("manual occupation options", () => {
  const options = listManualOccupationOptions();

  it("lists rubric occupations as available and codes without a rubric as not", () => {
    const mech = options.find((o) => o.anzscoCode === "233512");
    assert.equal(mech?.available, true);
    assert.equal(mech?.occupationId, "mechanical-engineer");
    assert.equal(mech?.flow, "academic");
    const noRubric = options.find((o) => o.anzscoCode === "263312");
    assert.equal(noRubric?.available, false);
    assert.equal(noRubric?.occupationId, null);
    assert.match(noRubric?.unavailableReason ?? "", /No rubric/);
    const elec = options.find((o) => o.anzscoCode === "312311");
    assert.equal(elec?.flow, "vocational_units");
    assert.equal(elec?.available, true);
    assert.equal(options.filter((o) => o.anzscoCode === "233999").length, 2);
  });

  it("resolves a code or an occupation id; rejects unknown, no-rubric and ambiguous codes", () => {
    const ok = resolveManualOccupation("233512", options);
    assert.ok(ok.ok);
    assert.deepEqual(ok.selection, {
      occupationId: "mechanical-engineer",
      anzscoCode: "233512",
      title: options.find((o) => o.anzscoCode === "233512")!.title,
    });
    const byId = resolveManualOccupation("mechatronics-engineer", options);
    assert.ok(byId.ok && byId.selection.anzscoCode === "233999");

    const unknown = resolveManualOccupation("999999", options);
    assert.ok(!unknown.ok);
    assert.match(unknown.error, /No rubric for ANZSCO 999999/);
    const noRubric = resolveManualOccupation("263312", options);
    assert.ok(!noRubric.ok);
    assert.match(noRubric.error, /No rubric/);
    const ambiguous = resolveManualOccupation("233999", options);
    assert.ok(!ambiguous.ok);
    assert.match(ambiguous.error, /more than one rubric/);
  });

  it("reads the saved choice from the manualAnzsco FieldSource row", () => {
    assert.equal(manualSelectionFrom([]), null);
    const sel = manualSelectionFrom([
      { field: MANUAL_ANZSCO_FIELD, degreeLevel: null, finalValue: "mechanical-engineer" },
    ]);
    assert.equal(sel?.anzscoCode, "233512");
    assert.equal(sel?.source, "assessor");
    // A level-scoped row or an unknown value is ignored.
    assert.equal(
      manualSelectionFrom([{ field: MANUAL_ANZSCO_FIELD, degreeLevel: "bachelor", finalValue: "mechanical-engineer" }]),
      null,
    );
    assert.equal(manualSelectionFrom([{ field: MANUAL_ANZSCO_FIELD, degreeLevel: null, finalValue: "nope" }]), null);
  });

  it("keeps earlier ANZSCO choices on the manualAnzsco row", () => {
    const history = occupationSelectionHistoryFrom([
      {
        field: MANUAL_ANZSCO_FIELD,
        degreeLevel: null,
        finalValue: "civil-engineer",
        alternatives: {
          history: [
            {
              anzscoCode: "233512",
              title: "Mechanical Engineer",
              occupationId: "mechanical-engineer",
              source: "user",
              reason: "No ANZSCO reached 50%.",
              replacedAt: "2026-11-26T00:00:00.000Z",
            },
          ],
        },
      },
    ]);
    assert.equal(history.length, 1);
    assert.equal(history[0]?.anzscoCode, "233512");
    assert.equal(history[0]?.source, "user");
    assert.equal(occupationSelectionHistoryFrom([]).length, 0);
  });

  it("clear then re-select keeps both history entries", () => {
    const geo = resolveManualOccupation("233212");
    const mech = resolveManualOccupation("233512");
    assert.ok(geo.ok && mech.ok);
    const empty: ManualAnzscoState = { finalValue: "", extractedValue: "", source: null, history: [] };
    const first = applyManualSelection(empty, { ...geo.selection, source: "user" }, { now: "2026-11-26T00:00:00.000Z" });
    const replaced = applyManualSelection(
      first,
      { ...mech.selection, source: "user" },
      { now: "2026-11-26T00:01:00.000Z", reason: "replaced" },
    );
    const cleared = applyManualSelection(replaced, null, { now: "2026-11-26T00:02:00.000Z" });
    assert.equal(cleared.finalValue, "");
    assert.equal(cleared.history.length, 2);
    assert.equal(cleared.history[1]?.cleared, true);
    assert.equal(cleared.history[1]?.title, "Mechanical Engineer");
    assert.equal(cleared.history[1]?.reason, "Cleared");
    assert.equal(
      manualSelectionFrom([{ field: MANUAL_ANZSCO_FIELD, degreeLevel: null, finalValue: cleared.finalValue }]),
      null,
    );
    const again = applyManualSelection(cleared, { ...geo.selection, source: "user" }, { now: "2026-11-26T00:03:00.000Z" });
    assert.equal(again.history.length, 2);
    assert.equal(again.finalValue, geo.selection.occupationId);
    assert.equal(again.history[0]?.anzscoCode, "233212");
    assert.equal(again.history[1]?.cleared, true);
    const read = occupationSelectionHistoryFrom([
      {
        field: MANUAL_ANZSCO_FIELD,
        degreeLevel: null,
        finalValue: "",
        alternatives: { history: again.history },
      },
    ]);
    assert.equal(read.length, 2);
    assert.equal(read[1]?.cleared, true);
  });
});

describe("assessor-selected occupation (Gate 1 manual review)", () => {
  const mech = resolveManualOccupation("233512");
  assert.ok(mech.ok);

  it("without a choice a manual-review case is blocked (nothing scored)", () => {
    const r = assessExtractedSubjects(ENG, { qualifications: MANUAL_REVIEW });
    assert.equal(r.gate1?.result, "manual_review");
    assert.deepEqual(r.candidates ?? [], []);
    assert.equal(r.assessorSelected, undefined);
  });

  it("unlocks full occupation scores on manual review; selection only marks the result", () => {
    const r = assessExtractedSubjects(ENG, { qualifications: MANUAL_REVIEW, manualSelection: mech.selection });
    assert.equal(r.gate1?.result, "manual_review");
    assert.equal(r.assessorSelected?.occupationId, mech.selection.occupationId);
    assert.equal(r.assessorSelected?.anzscoCode, "233512");
    assert.equal(r.assessorSelected?.source, "assessor");
    const codes = (r.candidates ?? []).map((c) => c.anzscoCode.replace(/\s+/g, ""));
    assert.ok(codes.includes("233512"), "chosen occupation is among scored cards");
    assert.ok(codes.length > 1, "Issue 5: full list scored, not only the pick");
    const mechCard = (r.candidates ?? []).find((c) => c.anzscoCode.replace(/\s+/g, "") === "233512")!;
    assert.ok(mechCard.matches.length > 0, "matched subjects are shown");
    assert.ok(Array.isArray(mechCard.unmatched));
    assert.ok(mechCard.missingSubjects.tier1 && mechCard.missingSubjects.tier2);
    assert.equal(riskGateBlockReason(r), null);
  });

  it("keeps a checked, user-selected occupation available for Risk when outside the shortlist", () => {
    const aeronautical = resolveManualOccupation("aeronautical-engineer");
    assert.ok(aeronautical.ok);
    const r = assessExtractedSubjects(ENG, {
      qualifications: OPEN,
      manualSelection: { ...aeronautical.selection, source: "user" },
      userSelectedContinue: true,
    });
    assert.equal(r.assessorSelected?.occupationId, "aeronautical-engineer");
    assert.ok(
      r.candidates?.some(
        (candidate) =>
          candidate.anzscoCode === aeronautical.selection.anzscoCode &&
          candidate.title === aeronautical.selection.title,
      ),
      "the selected occupation must be included so Risk can resolve it",
    );
  });

  it("is ignored when Gate 1 is open (normal routed run)", () => {
    const r = assessExtractedSubjects(ENG, { qualifications: OPEN, manualSelection: mech.selection });
    assert.equal(r.gate1?.result, "open");
    assert.equal(r.assessorSelected, undefined);
    assert.ok((r.candidates ?? []).length > 1);
  });
});

describe("riskGateBlockReason", () => {
  const gate = (result: Gate1Decision["result"]) => ({ result }) as Gate1Decision;
  const sel = { anzscoCode: "233512", title: "Mechanical Engineer", occupationId: "mechanical-engineer" };
  it("open runs; manual review runs only with an assessor-selected occupation; not eligible never", () => {
    assert.equal(riskGateBlockReason({}), null);
    assert.equal(riskGateBlockReason({ gate1: gate("open") }), null);
    assert.match(riskGateBlockReason({ gate1: gate("manual_review") }) ?? "", /manual review/);
    assert.equal(riskGateBlockReason({ gate1: gate("manual_review"), assessorSelected: sel }), null);
    assert.match(riskGateBlockReason({ gate1: gate("not_eligible"), assessorSelected: sel }) ?? "", /not eligible/);
    assert.match(
      riskGateBlockReason({
        gate1: gate("open"),
        workflowRouting: {
          kind: "manual_intervention",
          code: "closed_track",
          message: "Needs manual intervention.",
          minConfidence: 50,
          highestConfidence: 80,
          allowRisk: false,
        },
      }) ?? "",
      /manual intervention/,
    );
  });
});

describe("resolveSubjects savedOnly (Assessment re-run never re-extracts)", () => {
  const transcripts = [{ id: "t1", text: "Transcript text", degreeLevel: "bachelor", createdAt: new Date(0) }];
  const base = {
    caseId: "case-test",
    transcripts,
    subjectHash: "new-hash",
    previousExtraction: undefined,
    legacyHashMatches: false,
    docLevel: () => "bachelor" as const,
    useLlm: true,
    deadlineMs: Date.now() + 1_000,
  };

  it("no saved subjects: returns null instead of extracting", async () => {
    const r = await resolveSubjects({ ...base, persistedRows: [], savedHash: null, savedOnly: true });
    assert.equal(r, null);
  });

  it("stale saved subjects are scored as saved (not cached), never re-read", async () => {
    const r = await resolveSubjects({ ...base, persistedRows: ENG, savedHash: "old-hash", savedOnly: true });
    assert.ok(r);
    assert.equal(r.rows.length, ENG.length);
    assert.equal(r.extraction.source, "persisted");
    assert.equal(r.extraction.subjectHash, "old-hash");
    assert.equal(r.cacheable, false);
  });

  it("current saved subjects are used even when force is set", async () => {
    const r = await resolveSubjects({
      ...base,
      persistedRows: ENG,
      savedHash: "new-hash",
      savedOnly: true,
      force: true,
    });
    assert.ok(r);
    assert.equal(r.extraction.source, "persisted");
    assert.equal(r.cacheable, true);
  });
});

describe("telecommunications group in the manual picker", () => {
  const options = listManualOccupationOptions();
  const TELECOM = [
    ["313212", "313212"],
    ["313213", "telecommunications-network-planner"],
    ["313214", "313214"],
  ] as const;

  it("lists 313212, 313213 and 313214 once each, selectable, with the telecom_group flow", () => {
    for (const [code, id] of TELECOM) {
      const hits = options.filter((o) => o.anzscoCode === code);
      assert.equal(hits.length, 1, `${code} listed once`);
      const o = hits[0]!;
      assert.equal(o.available, true, code);
      assert.equal(o.flow, "telecom_group", code);
      assert.equal(o.occupationId, id, code);
      assert.equal(o.unavailableReason, null, code);
      assert.ok(o.title.length > 0, code);
    }
  });

  it("resolves each telecom code by ANZSCO code and by id", () => {
    for (const [code, id] of TELECOM) {
      const byCode = resolveManualOccupation(code, options);
      assert.ok(byCode.ok, code);
      if (byCode.ok) assert.equal(byCode.selection.occupationId, id);
      const byId = resolveManualOccupation(id, options);
      assert.ok(byId.ok, id);
      if (byId.ok) assert.equal(byId.selection.anzscoCode, code);
    }
  });
});
