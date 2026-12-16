import { Prisma } from "@prisma/client";
import { prisma } from "./db";

export async function recordAudit(input: {
  userId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  description: string;
  metadata?: Prisma.InputJsonValue;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        description: input.description,
        metadata: input.metadata,
      },
    });
  } catch (error) {
    console.error("Không thể ghi nhật ký hoạt động:", error);
  }
}
