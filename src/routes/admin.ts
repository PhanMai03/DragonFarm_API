import { Router } from "express";
import { prisma } from "../db";
import { requireAuth, requireRole } from "../auth";
import { UserRole } from "@prisma/client";

const router = Router();
router.use(requireAuth, requireRole(UserRole.ADMIN));

// Xem danh sách tài khoản, không trả về passwordHash.
router.get("/users", async (_req, res) => {
  const users = await prisma.user.findMany({ select: { id: true, email: true, name: true, role: true, createdAt: true }, orderBy: { createdAt: "desc" } });
  res.json(users);
});

// Xem toàn bộ vườn và chủ sở hữu để quản trị hệ thống.
router.get("/farms", async (_req, res) => {
  const farms = await prisma.farm.findMany({ include: { owner: { select: { id: true, email: true, name: true } }, _count: { select: { cycles: true } } }, orderBy: { createdAt: "desc" } });
  res.json(farms);
});

// Xem số liệu tổng quan lấy trực tiếp từ database.
router.get("/summary", async (_req, res) => {
  const [users, farms, cycles, expenses] = await Promise.all([
    prisma.user.count(),
    prisma.farm.count(),
    prisma.farmCycle.count(),
    prisma.expense.aggregate({ _sum: { amount: true } }),
  ]);
  res.json({ users, farms, cycles, totalExpenses: expenses._sum.amount ?? 0 });
});

export default router;
