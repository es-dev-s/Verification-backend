import { z } from "zod";

export const degreeLevelSchema = z.enum([
  "diploma",
  "advanced_diploma",
  "bachelor",
  "master",
  "phd",
]);

export type DegreeLevelLabel = z.infer<typeof degreeLevelSchema>;

/**
 * A missing, empty or oddly typed field is null, never a rejected read:
 * "start": 2019 → "2019", an omitted key → null. Only a failed call or
 * unparseable JSON may send an education read to the heuristic fallback.
 */
const lenientText = z.preprocess((v) => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && !/^(?:null|n\/a|none|unknown)$/i.test(t) ? t : null;
}, z.string().nullable());

const lenientScore = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? v : null),
  z.number().nullable(),
);

export const educationExtractSchema = z.object({
  degreeTitle: lenientText,
  institution: lenientText,
  country: lenientText,
  start: lenientText,
  end: lenientText,
  statedDuration: lenientText,
  multipleBachelors: z.boolean().optional().default(false).catch(false),
  confidence: z
    .object({
      degreeTitle: lenientScore.optional(),
      institution: lenientScore.optional(),
      country: lenientScore.optional(),
      start: lenientScore.optional(),
      end: lenientScore.optional(),
      statedDuration: lenientScore.optional(),
    })
    .optional()
    .catch(undefined),
});

export type EducationExtract = z.infer<typeof educationExtractSchema>;

/** One education entry detected on a CV, tagged with a degree-level guess. */
export const cvEducationEntrySchema = educationExtractSchema.extend({
  degreeLevel: degreeLevelSchema,
});

export type CvEducationEntry = z.infer<typeof cvEducationEntrySchema>;

export const cvEducationExtractSchema = z.object({
  entries: z.array(cvEducationEntrySchema),
});

export type CvEducationExtract = z.infer<typeof cvEducationExtractSchema>;

export const educationSourceExtractSchema = educationExtractSchema.extend({
  /** "" when the model left it out; resolveLevelSources matches a lone source anyway. */
  documentId: z.preprocess((v) => (v == null ? "" : String(v).trim()), z.string()),
  documentType: z
    .preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.enum(["CV", "TRANSCRIPT", "CERTIFICATE"]))
    .catch("TRANSCRIPT"),
  /** Present when the source is a CV multi-entry flatten, or when a level-scoped parse tags the row. */
  degreeLevel: degreeLevelSchema.nullable().optional().catch(null),
});

/** One source object returned without the "sources" wrapper is read as that one source. */
export const educationMultiExtractSchema = z.object({
  sources: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((s) => s && typeof s === "object") : []),
    z.array(educationSourceExtractSchema),
  ),
});

export function educationMultiFromModel(data: unknown): unknown {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const o = data as Record<string, unknown>;
    if (!("sources" in o) && ("degreeTitle" in o || "institution" in o)) return { sources: [o] };
  }
  return data;
}

export type EducationMultiExtract = z.infer<typeof educationMultiExtractSchema>;

export const experienceRowSchema = z.object({
  employer: z.string().nullable(),
  title: z.string().nullable(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  domainMatch: z.boolean().nullable(),
  confidence: z
    .object({
      employer: z.number().nullable().optional(),
      title: z.number().nullable().optional(),
      start: z.number().nullable().optional(),
      end: z.number().nullable().optional(),
    })
    .optional(),
});

export const experienceExtractSchema = z.object({
  rows: z.array(experienceRowSchema),
  /** Applicant's full name from the top of the CV (Clients page only). */
  applicantName: z.string().nullable().optional(),
});

export type ExperienceExtract = z.infer<typeof experienceExtractSchema>;

export type DocumentTypeLabel = "CV" | "TRANSCRIPT" | "CERTIFICATE";

export type PerSourceEducation = {
  documentId: string;
  documentType: DocumentTypeLabel;
  extract: EducationExtract;
  degreeLevel?: DegreeLevelLabel | null;
};
