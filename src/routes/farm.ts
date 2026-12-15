import { Router } from "express";
import { prisma } from "../db";
import { requireAuth } from "../auth";
import {
  calculateBreakEven,
  calculateElectricityCost,
  calculateNightKwh,
  calculateProfit,
} from "../calculations";

const router = Router();
router.use(requireAuth);

async function getFarmForUser(farmId: string, userId: string) {
  return prisma.farm.findFirst({ where: { id: farmId, ownerId: userId } });
}

// Lấy danh sách vườn của thành viên đang đăng nhập.
router.get("/", async (req, res) => {
  const farms = await prisma.farm.findMany({ where: { ownerId: req.user!.id }, include: { cycles: { orderBy: { startedAt: "desc" } } } });
  res.json(farms);
});

// Tạo một vườn mới từ dữ liệu người dùng gửi lên.
router.post("/", async (req, res) => {
  try {
    const { name, areaM2, description } = req.body as { name?: string; areaM2?: number; description?: string };
    if (!name?.trim()) { res.status(400).json({ message: "Tên vườn là bắt buộc." }); return; }
    const farm = await prisma.farm.create({ data: { ownerId: req.user!.id, name: name.trim(), areaM2, description } });
    res.status(201).json(farm);
  } catch { res.status(500).json({ message: "Không thể tạo vườn." }); }
});

// Tạo đợt canh tác và ghi nhận thông số dùng để tính điện.
router.post("/:farmId/cycles", async (req, res) => {
  try {
    if (!(await getFarmForUser(req.params.farmId, req.user!.id))) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
    const data = req.body as { name?: string; startedAt?: string; bulbCount?: number; bulbWattage?: number; hoursPerNight?: number; appliedPricePerKwh?: number; vatPercent?: number; estimatedYieldKg?: number };
    if (!data.name || data.bulbCount == null || data.bulbWattage == null || data.hoursPerNight == null || data.appliedPricePerKwh == null || data.estimatedYieldKg == null) { res.status(400).json({ message: "Thiếu thông tin đợt canh tác." }); return; }
    const cycle = await prisma.farmCycle.create({ data: { farmId: req.params.farmId, name: data.name, startedAt: data.startedAt ? new Date(data.startedAt) : new Date(), bulbCount: data.bulbCount, bulbWattage: data.bulbWattage, hoursPerNight: data.hoursPerNight, appliedPricePerKwh: data.appliedPricePerKwh, vatPercent: data.vatPercent ?? 0, estimatedYieldKg: data.estimatedYieldKg } });
    res.status(201).json(cycle);
  } catch { res.status(400).json({ message: "Dữ liệu đợt canh tác không hợp lệ." }); }
});

// Ghi nhận một đêm chiếu sáng và tự tính kWh theo công thức nghiệp vụ.
router.post("/cycles/:cycleId/nights", async (req, res) => {
  try {
    const { nightDate, status } = req.body as { nightDate?: string; status?: "ACTIVE" | "COMPLETED" | "CANCELLED" };
    const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } } });
    if (!cycle || !nightDate) { res.status(404).json({ message: "Không tìm thấy đợt hoặc thiếu ngày." }); return; }
    const night = await prisma.electricityNight.create({ data: { cycleId: cycle.id, nightDate: new Date(nightDate), status, kwhConsumed: calculateNightKwh(cycle.bulbCount, cycle.bulbWattage, cycle.hoursPerNight), appliedPricePerKwh: cycle.appliedPricePerKwh } });
    res.status(201).json(night);
  } catch { res.status(400).json({ message: "Không thể ghi nhận đêm chiếu sáng." }); }
});

// Bật hoặc tắt một đêm đã ghi, chỉ trong đợt của vườn thuộc tài khoản hiện tại.
router.patch("/cycles/:cycleId/nights/:nightId", async (req, res) => {
  try {
    const { status } = req.body as { status?: "ACTIVE" | "CANCELLED" };
    if (status !== "ACTIVE" && status !== "CANCELLED") {
      res.status(400).json({ message: "Trạng thái đêm không hợp lệ." });
      return;
    }

    const night = await prisma.electricityNight.findFirst({
      where: {
        id: req.params.nightId,
        cycleId: req.params.cycleId,
        cycle: { farm: { ownerId: req.user!.id } },
      },
    });
    if (!night) {
      res.status(404).json({ message: "Không tìm thấy đêm chong đèn." });
      return;
    }

    const updatedNight = await prisma.electricityNight.update({
      where: { id: night.id },
      data: { status },
    });
    res.json(updatedNight);
  } catch {
    res.status(400).json({ message: "Không thể đổi trạng thái đêm chong đèn." });
  }
});

// Ghi nhận chi phí vật tư, thuốc, nhân công hoặc chi phí khác.
router.post("/cycles/:cycleId/expenses", async (req, res) => {
  try {
    const { category, amount, occurredAt, description } = req.body as { category?: "FERTILIZER" | "PESTICIDE" | "LABOR" | "OTHER"; amount?: number; occurredAt?: string; description?: string };
    const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } } });
    if (!cycle || !category || amount == null || amount < 0) { res.status(400).json({ message: "Dữ liệu chi phí không hợp lệ." }); return; }
    const expense = await prisma.expense.create({ data: { cycleId: cycle.id, category, amount, occurredAt: occurredAt ? new Date(occurredAt) : new Date(), description } });
    res.status(201).json(expense);
  } catch { res.status(400).json({ message: "Không thể ghi nhận chi phí." }); }
});

// Ghi nhận sản lượng loại A/B và giá bán thực tế.
router.post("/cycles/:cycleId/harvests", async (req, res) => {
  try {
    const data = req.body as { harvestedAt?: string; gradeAKg?: number; gradeBKg?: number; gradeAPrice?: number; gradeBPrice?: number };
    const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } } });
    if (!cycle || data.gradeAKg == null || data.gradeBKg == null || data.gradeAPrice == null || data.gradeBPrice == null) { res.status(400).json({ message: "Dữ liệu thu hoạch không hợp lệ." }); return; }
    const harvest = await prisma.harvest.create({ data: { cycleId: cycle.id, harvestedAt: data.harvestedAt ? new Date(data.harvestedAt) : new Date(), gradeAKg: data.gradeAKg, gradeBKg: data.gradeBKg, gradeAPrice: data.gradeAPrice, gradeBPrice: data.gradeBPrice } });
    res.status(201).json(harvest);
  } catch { res.status(400).json({ message: "Không thể ghi nhận thu hoạch." }); }
});

// Tính tổng vốn, hòa vốn và lợi nhuận của một đợt canh tác.
router.get("/cycles/:cycleId/summary", async (req, res) => {
  const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } }, include: { nights: true, expenses: true, harvests: true } });
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  const electricityCost = calculateElectricityCost(cycle.nights, cycle.vatPercent);
  const breakEven = calculateBreakEven(electricityCost, cycle.expenses, cycle.estimatedYieldKg);
  const profit = calculateProfit(cycle.harvests, breakEven.totalCapital);
  res.json({ cycle, electricityCost, ...breakEven, ...profit });
});

export default router;
