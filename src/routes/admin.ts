import { Router } from "express";
import crypto from "crypto";
import { prisma } from "../db";
import { hashPassword, requireAuth, requireRole } from "../auth";
import { UserRole } from "@prisma/client";
import { calculateCycleFinancialSummary, calculateElectricityCost } from "../calculations";
import { recordAudit } from "../audit";
import { normalizeVietnamesePhone } from "../phone";
import { findUserByPhone } from "../users";

const router = Router();
router.use(requireAuth, requireRole(UserRole.ADMIN));

// Xem danh sách tài khoản, không trả về passwordHash.
router.get("/users", async (_req, res) => {
  const users = await prisma.user.findMany({ select: { id: true, email: true, phone: true, name: true, role: true, createdAt: true }, orderBy: { createdAt: "desc" } });
  res.json(users);
});

// Gán số điện thoại đã được quản trị viên xác minh trực tiếp với chủ tài khoản.
router.patch("/users/:userId/phone", async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.userId } });
    if (!user) { res.status(404).json({ message: "Không tìm thấy tài khoản." }); return; }
    const { phone } = req.body as { phone?: string | null };
    const normalizedPhone = phone === null ? null : normalizeVietnamesePhone(phone);
    if (phone !== null && !normalizedPhone) { res.status(400).json({ message: "Số điện thoại không hợp lệ." }); return; }
    if (normalizedPhone) {
      const existing = await findUserByPhone(normalizedPhone);
      if (existing && existing.id !== user.id) { res.status(409).json({ message: "Số điện thoại đã được gán cho tài khoản khác." }); return; }
    }
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { phone: normalizedPhone, tokenVersion: { increment: 1 } },
      select: { id: true, phone: true, email: true, name: true, role: true },
    });
    await recordAudit({
      userId: req.user!.id,
      action: "ASSIGN_PHONE",
      entityType: "User",
      entityId: updated.id,
      description: normalizedPhone ? `Quản trị viên gán số điện thoại cho "${updated.name}".` : `Quản trị viên gỡ số điện thoại khỏi "${updated.name}".`,
      metadata: { phoneAssigned: Boolean(normalizedPhone) },
    });
    res.json(updated);
  } catch {
    res.status(500).json({ message: "Không thể cập nhật số điện thoại tài khoản." });
  }
});

// Tạo mật khẩu tạm thời dùng một lần và thu hồi các token đang hoạt động.
router.post("/users/:userId/reset-password", async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.userId } });
    if (!user) { res.status(404).json({ message: "Không tìm thấy tài khoản." }); return; }
    const temporaryPassword = crypto.randomBytes(12).toString("base64url");
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(temporaryPassword),
        resetPasswordTokenHash: null,
        resetPasswordExpiresAt: null,
        tokenVersion: { increment: 1 },
      },
    });
    await recordAudit({
      userId: req.user!.id,
      action: "ADMIN_RESET_PASSWORD",
      entityType: "User",
      entityId: user.id,
      description: `Quản trị viên đặt lại mật khẩu cho "${user.name}".`,
    });
    res.json({ temporaryPassword, message: "Mật khẩu tạm chỉ được hiển thị lần này. Hãy gửi riêng cho chủ tài khoản." });
  } catch {
    res.status(500).json({ message: "Không thể đặt lại mật khẩu." });
  }
});

// Xem toàn bộ vườn và chủ sở hữu để quản trị hệ thống.
router.get("/farms", async (_req, res) => {
  const farms = await prisma.farm.findMany({
    include: {
      owner: { select: { id: true, email: true, name: true } },
      cycles: { orderBy: { startedAt: "desc" } },
      _count: { select: { cycles: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  res.json(farms);
});

// Xem cấu hình đơn giá điện và VAT đang áp dụng trên từng đợt canh tác.
router.get("/rates", async (_req, res) => {
  const cycles = await prisma.farmCycle.findMany({
    include: {
      farm: { select: { id: true, name: true, owner: { select: { id: true, name: true, email: true } } } },
    },
    orderBy: { updatedAt: "desc" },
  });
  res.json(cycles.map((cycle) => ({
    cycleId: cycle.id,
    cycleName: cycle.name,
    farmId: cycle.farmId,
    farmName: cycle.farm.name,
    ownerName: cycle.farm.owner.name,
    appliedPricePerKwh: cycle.appliedPricePerKwh,
    vatPercent: cycle.vatPercent,
    status: cycle.status,
    updatedAt: cycle.updatedAt,
  })));
});

// Cập nhật đơn giá điện và VAT cho một đợt canh tác.
router.patch("/cycles/:cycleId/rates", async (req, res) => {
  try {
    const { appliedPricePerKwh, vatPercent } = req.body as { appliedPricePerKwh?: number; vatPercent?: number };
    if (appliedPricePerKwh !== undefined
      && (typeof appliedPricePerKwh !== "number" || !Number.isFinite(appliedPricePerKwh) || appliedPricePerKwh < 0)) {
      res.status(400).json({ message: "Giá điện không được âm." });
      return;
    }
    if (vatPercent !== undefined
      && (typeof vatPercent !== "number" || !Number.isFinite(vatPercent) || vatPercent < 0 || vatPercent > 100)) {
      res.status(400).json({ message: "VAT phải nằm trong khoảng từ 0 đến 100." });
      return;
    }
    if (appliedPricePerKwh === undefined && vatPercent === undefined) {
      res.status(400).json({ message: "Cần gửi giá điện hoặc VAT." });
      return;
    }
    const cycle = await prisma.farmCycle.findUnique({ where: { id: req.params.cycleId } });
    if (!cycle) {
      res.status(404).json({ message: "Không tìm thấy đợt canh tác." });
      return;
    }
    const updated = await prisma.farmCycle.update({
      where: { id: cycle.id },
      data: {
        ...(appliedPricePerKwh !== undefined ? { appliedPricePerKwh } : {}),
        ...(vatPercent !== undefined ? { vatPercent } : {}),
      },
    });
    if (appliedPricePerKwh !== undefined) {
      await prisma.electricityNight.updateMany({
        where: { cycleId: cycle.id },
        data: { appliedPricePerKwh },
      });
    }
    await recordAudit({
      userId: req.user!.id,
      action: "UPDATE_RATES",
      entityType: "FarmCycle",
      entityId: cycle.id,
      description: `Cập nhật đơn giá điện và VAT cho đợt "${updated.name}".`,
      metadata: { appliedPricePerKwh: updated.appliedPricePerKwh, vatPercent: updated.vatPercent },
    });
    res.json(updated);
  } catch {
    res.status(400).json({ message: "Không thể cập nhật đơn giá điện hoặc VAT." });
  }
});

// Đối soát toàn bộ đợt canh tác bằng dữ liệu điện, chi phí và thu hoạch thật.
router.get("/reconciliation", async (_req, res) => {
  const cycles = await prisma.farmCycle.findMany({
    include: {
      farm: { select: { id: true, name: true, owner: { select: { id: true, name: true, email: true } } } },
      nights: true,
      expenses: { include: { payments: true } },
      harvests: true,
    },
    orderBy: { startedAt: "desc" },
  });
  res.json(cycles.map((cycle) => {
    const electricityCost = cycle.cycleType === "NGHICH_VU"
      ? calculateElectricityCost(cycle.nights, cycle.vatPercent)
      : 0;
    const financials = calculateCycleFinancialSummary(
      electricityCost,
      cycle.expenses,
      cycle.harvests,
      cycle.estimatedYieldKg,
    );
    const activeNights = cycle.cycleType === "NGHICH_VU"
      ? cycle.nights.filter((night) => night.status === "ACTIVE").length
      : 0;
    return {
      cycleId: cycle.id,
      cycleName: cycle.name,
      cycleType: cycle.cycleType,
      cycleStatus: cycle.status,
      startedAt: cycle.startedAt,
      endedAt: cycle.endedAt,
      farm: cycle.farm,
      totalNights: cycle.cycleType === "NGHICH_VU" ? cycle.nights.length : 0,
      activeNights,
      expenseCount: cycle.expenses.length,
      harvestCount: cycle.harvests.length,
      electricityCost,
      totalCapital: financials.totalCapital,
      breakEvenPrice: financials.breakEvenPrice,
      revenue: financials.revenue,
      profit: financials.profit,
      bookProfit: financials.bookProfit,
      cashProfit: financials.cashProfit,
      totalDebt: financials.totalDebt,
    };
  }));
});

// Xem nhật ký thao tác thực tế được ghi bởi hệ thống.
router.get("/audit", async (_req, res) => {
  const logs = await prisma.auditLog.findMany({
    include: { user: { select: { id: true, name: true, email: true, role: true } } },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  res.json(logs);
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
