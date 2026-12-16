import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { normalizeVietnamesePhone } from "./phone";

export async function findUserByPhone(phone: string) {
  const exact = await prisma.user.findUnique({ where: { phone } });
  if (exact) return exact;

  const users = await prisma.user.findMany({
    where: { phone: { not: null } },
    select: { id: true, phone: true },
  });
  const matches = users.filter((user) => normalizeVietnamesePhone(user.phone) === phone);
  if (matches.length !== 1) return null;

  const user = await prisma.user.findUnique({ where: { id: matches[0].id } });
  if (!user) return null;
  try {
    return await prisma.user.update({ where: { id: user.id }, data: { phone } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}
