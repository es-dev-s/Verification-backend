import "../src/config.js";
import { PrismaClient } from "@prisma/client";
import { writeFileSync } from "node:fs";

for (const key of ["DATABASE_URL"]) {
  const v = process.env[key];
  if (v && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    process.env[key] = v.slice(1, -1);
  }
}

const p = new PrismaClient();
const doc = await p.document.findFirst({
  where: { originalName: { contains: "SYN03", mode: "insensitive" } },
  orderBy: { updatedAt: "desc" },
  select: { text: true, originalName: true },
});
console.log("name", doc?.originalName, "len", doc?.text?.length);
if (doc?.text) {
  writeFileSync("scripts/syn03-text.txt", doc.text, "utf8");
  console.log("wrote scripts/syn03-text.txt");
}
await p.$disconnect();
