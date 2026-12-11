import "../src/config.js";
import { prisma } from "../src/lib/prisma.js";
const docs = await prisma.document.findMany({
  where: { originalName: { contains: "Barinder", mode: "insensitive" } },
  select: { id: true, caseId: true, originalName: true, status: true, type: true, degreeLevel: true, sha256: true, createdAt: true, text: true },
  orderBy: { createdAt: "desc" },
});
for (const d of docs) console.log(JSON.stringify({ ...d, text: undefined, textLen: d.text?.length ?? 0 }));
const latest = docs.find((d) => d.text?.trim());
if (latest) {
  const fs = await import("node:fs");
  fs.mkdirSync(".cache", { recursive: true });
  fs.writeFileSync(".cache/barinder.txt", latest.text!);
  console.log("wrote .cache/barinder.txt from", latest.id, "case", latest.caseId);
}
await prisma.$disconnect();
