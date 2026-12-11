import { PrismaClient } from "@prisma/client";

const p = new PrismaClient();
async function main() {
  const docs = await p.document.findMany({
    where: {
      OR: [
        { originalName: { contains: "Sri", mode: "insensitive" } },
        { originalName: { contains: "Lanka", mode: "insensitive" } },
        { text: { contains: "Bachelor of the Science of Engineering" } },
        { text: { contains: "MORATUWA" } },
        { text: { contains: "Level 1 Semester" } },
      ],
    },
    select: {
      id: true,
      caseId: true,
      originalName: true,
      type: true,
      degreeLevel: true,
      extractionMethod: true,
      format: true,
      sha256: true,
      text: true,
      storagePath: true,
    },
    take: 15,
  });
  console.log(`found ${docs.length} docs`);
  for (const d of docs) {
    console.log(
      JSON.stringify(
        {
          id: d.id,
          caseId: d.caseId,
          name: d.originalName,
          type: d.type,
          level: d.degreeLevel,
          method: d.extractionMethod,
          format: d.format,
          sha: d.sha256,
          path: d.storagePath,
          len: d.text?.length ?? 0,
          head: d.text?.slice(0, 300),
        },
        null,
        2,
      ),
    );
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await p.$disconnect();
  });
