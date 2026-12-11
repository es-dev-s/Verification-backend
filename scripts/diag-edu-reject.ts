/** Recent education read outcomes (FieldSource transcript.educationRead rows). */
import "../src/config.js";
import { prisma } from "../src/lib/prisma.js";

const rows = await prisma.fieldSource.findMany({
  where: { field: "transcript.educationRead" },
  orderBy: { id: "desc" },
  take: 40,
  select: { caseId: true, degreeLevel: true, finalValue: true },
});
const counts = new Map<string, number>();
for (const r of rows) {
  const v = JSON.parse(r.finalValue ?? "{}") as { source?: string; rejectReason?: string | null };
  const key = `${v.source} | ${(v.rejectReason ?? "").slice(0, 90)}`;
  counts.set(key, (counts.get(key) ?? 0) + 1);
  console.log(r.caseId, r.degreeLevel, v.source, (v.rejectReason ?? "").slice(0, 120));
}
console.log("\n--- grouped ---");
for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(n, k);
await prisma.$disconnect();
