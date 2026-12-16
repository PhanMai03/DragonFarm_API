import { Router } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { requireAuth } from "../auth";
import { recordAudit } from "../audit";
import {
  calculateCycleFinancialSummary,
  calculateElectricityCost,
  calculateExpenseDebt,
  calculateExpenseSummary,
  calculateNightKwh,
  type ExpenseSummaryGroupBy,
  type ExpenseSummaryLine,
} from "../calculations";
import { buildCycleExcel, buildCyclePdf, createCycleReport } from "../reports";

const router = Router();
router.use(requireAuth);

const reportRequestLimit = 5;
const reportWindowMs = 60_000;

async function loadCycleReport(cycleId: string, userId: string) {
  const cycle = await prisma.farmCycle.findFirst({
    where: { id: cycleId, farm: { ownerId: userId } },
    include: {
      farm: { select: { name: true } },
      nights: { orderBy: { nightDate: "asc" } },
      expenses: { include: { payments: { orderBy: { paidAt: "asc" } } }, orderBy: { occurredAt: "asc" } },
      harvests: { orderBy: { harvestedAt: "asc" } },
      activities: {
        where: { deletedAt: null },
        include: { expense: { select: { amount: true, description: true, supplierName: true } } },
        orderBy: { doneAt: "asc" },
      },
    },
  });
  return cycle ? createCycleReport(cycle) : null;
}

function setReportHeaders(res: import("express").Response, cycleId: string, extension: "xlsx" | "pdf") {
  const contentTypes = {
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf",
  };
  const safeCycleId = cycleId.replace(/[^A-Za-z0-9_-]/g, "") || "cycle";
  res.set({
    "Content-Type": contentTypes[extension],
    "Content-Disposition": `attachment; filename="bao-cao-${safeCycleId}.${extension}"`,
    "Cache-Control": "private, no-store",
  });
}

async function exportCycleReport(
  cycleId: string,
  userId: string,
  extension: "xlsx" | "pdf",
  res: import("express").Response,
) {
  const report = await loadCycleReport(cycleId, userId);
  if (!report) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }

  const recentExports = await prisma.auditLog.count({
    where: {
      userId,
      action: "EXPORT_REPORT",
      createdAt: { gte: new Date(Date.now() - reportWindowMs) },
    },
  });
  if (recentExports >= reportRequestLimit) {
    res.status(429).json({ message: "Bạn đã xuất nhiều báo cáo liên tiếp. Vui lòng đợi một phút rồi thử lại." });
    return;
  }
  await prisma.auditLog.create({
    data: {
      userId,
      action: "EXPORT_REPORT",
      entityType: "FarmCycle",
      entityId: report.cycle.id,
      description: `Xuất báo cáo ${extension.toUpperCase()} cho đợt "${report.cycle.name}".`,
    },
  });

  const file = extension === "xlsx" ? await buildCycleExcel(report) : await buildCyclePdf(report);
  setReportHeaders(res, report.cycle.id, extension);
  res.send(file);
}

const activityTypeValues = new Set(["WATERING", "FERTILIZER", "PRUNING", "SPRAYING", "WEEDING", "OTHER"]);
type FarmActivityType = "WATERING" | "FERTILIZER" | "PRUNING" | "SPRAYING" | "WEEDING" | "OTHER";
const cycleStageValues = new Set(["RECOVERY", "LIGHTING", "FRUIT_GROWING"]);
type FarmCycleStage = "RECOVERY" | "LIGHTING" | "FRUIT_GROWING";
const cycleTypeValues = new Set(["NGHICH_VU", "THUAN_VU"]);
type FarmCycleType = "NGHICH_VU" | "THUAN_VU";

async function getFarmForUser(farmId: string, userId: string) {
  return prisma.farm.findFirst({ where: { id: farmId, ownerId: userId } });
}

async function getCycleForUser(cycleId: string, userId: string) {
  return prisma.farmCycle.findFirst({ where: { id: cycleId, farm: { ownerId: userId } } });
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value)) return false;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    && Number.isFinite(Date.parse(value));
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function supplierKey(value: string) {
  return value.trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[đĐ]/g, (letter) => letter === "đ" ? "d" : "D")
    .toLocaleLowerCase("vi");
}

function productKey(value: string) {
  return value.trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[đĐ]/g, (letter) => letter === "đ" ? "d" : "D")
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("vi");
}

function isActivityType(value: unknown): value is FarmActivityType {
  return typeof value === "string" && activityTypeValues.has(value);
}

function isCycleStage(value: unknown): value is FarmCycleStage {
  return typeof value === "string" && cycleStageValues.has(value);
}

function isCycleType(value: unknown): value is FarmCycleType {
  return typeof value === "string" && cycleTypeValues.has(value);
}

function isCycleStatus(value: unknown): value is "ACTIVE" | "COMPLETED" | "CANCELLED" {
  return typeof value === "string" && ["ACTIVE", "COMPLETED", "CANCELLED"].includes(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function validateCycleLightingConfig(
  cycleType: FarmCycleType,
  bulbCount: unknown,
  bulbWattage: unknown,
  hoursPerNight: unknown,
  appliedPricePerKwh: unknown,
) {
  if (cycleType === "NGHICH_VU") {
    if (!isPositiveInteger(bulbCount) || !isPositiveNumber(bulbWattage)
      || !isPositiveNumber(hoursPerNight) || hoursPerNight > 24
      || !isNonNegativeNumber(appliedPricePerKwh)) {
      return "Vụ chong đèn cần số bóng, công suất, giờ bật, giá điện và thuế hợp lệ.";
    }
    return null;
  }
  if ((bulbCount !== undefined && bulbCount !== null && !isPositiveInteger(bulbCount))
    || (bulbWattage !== undefined && bulbWattage !== null && !isPositiveNumber(bulbWattage))
    || (hoursPerNight !== undefined && hoursPerNight !== null
      && (!isPositiveNumber(hoursPerNight) || hoursPerNight > 24))
    || (appliedPricePerKwh !== undefined && !isNonNegativeNumber(appliedPricePerKwh))) {
    return "Thông số chong đèn không hợp lệ.";
  }
  return null;
}

function isOptionalString(value: unknown, maxLength: number) {
  return value === undefined || value === null || (typeof value === "string" && value.length <= maxLength);
}

function isOptionalDate(value: unknown) {
  return value === undefined || value === null || (typeof value === "string" && isValidDate(value));
}

function getCycleTimelineWarnings(cycle: {
  cycleType: FarmCycleType;
  lightingStartDate: Date | null;
  budDate: Date | null;
  bloomDate: Date | null;
  expectedHarvestDate: Date | null;
  actualHarvestDate: Date | null;
}) {
  const milestones = [
    ...(cycle.cycleType === "NGHICH_VU" ? [{ label: "Ngày bắt đầu chong đèn", date: cycle.lightingStartDate }] : []),
    { label: "Ngày thấy nụ", date: cycle.budDate },
    { label: "Ngày nở hoa", date: cycle.bloomDate },
    { label: "Ngày dự kiến hái", date: cycle.expectedHarvestDate },
    { label: "Ngày thu hoạch thực tế", date: cycle.actualHarvestDate },
  ].filter((milestone): milestone is { label: string; date: Date } => milestone.date !== null);
  const warnings: string[] = [];
  for (let index = 1; index < milestones.length; index += 1) {
    const previous = milestones[index - 1];
    const current = milestones[index];
    if (current.date < previous.date) {
      warnings.push(`${current.label} đang trước ${previous.label}.`);
    }
  }
  return warnings;
}

async function syncActualHarvestDate(tx: Prisma.TransactionClient, cycleId: string) {
  const latestHarvest = await tx.harvest.findFirst({
    where: { cycleId },
    select: { harvestedAt: true },
    orderBy: { harvestedAt: "desc" },
  });
  const actualHarvestDate = latestHarvest?.harvestedAt ?? null;
  await tx.farmCycle.update({ where: { id: cycleId }, data: { actualHarvestDate } });
  return actualHarvestDate;
}

function startOfUtcDay(value: Date) {
  return Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
}

type ActivityExpenseInput = {
  amount: number;
  isCredit: boolean;
  supplierName: string | null;
  dueDate: Date | null;
  description: string | null;
};

type ActivityInput = {
  type?: unknown;
  doneAt?: unknown;
  productName?: unknown;
  quantity?: unknown;
  unit?: unknown;
  target?: unknown;
  preHarvestDays?: unknown;
  note?: unknown;
  stage?: unknown;
};

function suggestCycleStage(
  cycle: { cycleType: FarmCycleType; lightingStartDate: Date | null; bloomDate: Date | null },
  doneAt: Date,
): FarmCycleStage {
  const activityDay = startOfUtcDay(doneAt);
  if (cycle.bloomDate && activityDay >= startOfUtcDay(cycle.bloomDate)) return "FRUIT_GROWING";
  if (cycle.cycleType === "NGHICH_VU" && cycle.lightingStartDate
    && activityDay >= startOfUtcDay(cycle.lightingStartDate)) return "LIGHTING";
  return "RECOVERY";
}

function validateActivityInput(
  data: ActivityInput,
  activityType: FarmActivityType,
  cycleType: FarmCycleType,
) {
  if (data.doneAt !== undefined && (typeof data.doneAt !== "string" || !isValidDate(data.doneAt))) return "Ngày làm việc không hợp lệ.";
  if (!isOptionalString(data.productName, 120)) return "Tên sản phẩm không hợp lệ.";
  if (data.quantity !== undefined && data.quantity !== null && !isNonNegativeNumber(data.quantity)) return "Số lượng phải là số không âm.";
  if (!isOptionalString(data.unit, 30)) return "Đơn vị không hợp lệ.";
  if (!isOptionalString(data.target, 160)) return "Thông tin sâu bệnh cần xử lý không hợp lệ.";
  if (data.preHarvestDays !== undefined && data.preHarvestDays !== null
    && (!Number.isInteger(data.preHarvestDays) || Number(data.preHarvestDays) < 0)) return "Số ngày cách ly phải là số nguyên không âm.";
  if (activityType !== "SPRAYING" && data.preHarvestDays != null) return "Chỉ hoạt động xịt thuốc mới có ngày cách ly.";
  if (data.stage !== undefined && data.stage !== null && !isCycleStage(data.stage)) return "Giai đoạn chăm sóc không hợp lệ.";
  if (data.stage === "LIGHTING" && cycleType === "THUAN_VU") return "Đợt trái mùa không có giai đoạn chong đèn.";
  if (!isOptionalString(data.note, 1000)) return "Ghi chú không hợp lệ.";
  return null;
}

function parseActivityExpense(value: unknown, activityType: FarmActivityType, productName: string | null, note: string | null) {
  if (value === undefined || value === null) return { expense: null, error: null };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { expense: null, error: "Thông tin chi phí không hợp lệ." };
  }
  if (activityType !== "FERTILIZER" && activityType !== "SPRAYING") {
    return { expense: null, error: "Chỉ hoạt động bón phân hoặc xịt thuốc mới tạo kèm chi phí." };
  }
  const data = value as {
    amount?: unknown;
    isCredit?: unknown;
    supplierName?: unknown;
    dueDate?: unknown;
    description?: unknown;
  };
  if (!isPositiveNumber(data.amount)) return { expense: null, error: "Số tiền chi phí phải lớn hơn 0." };
  const isCredit = data.isCredit ?? false;
  if (typeof isCredit !== "boolean") return { expense: null, error: "Trạng thái mua chịu không hợp lệ." };
  if (isCredit && !isOptionalString(data.supplierName, 120)) return { expense: null, error: "Tên đại lý không hợp lệ." };
  if (isCredit && data.dueDate !== undefined && data.dueDate !== null && (typeof data.dueDate !== "string" || !isValidDate(data.dueDate))) {
    return { expense: null, error: "Hạn trả không hợp lệ." };
  }
  if (!isOptionalString(data.description, 500)) return { expense: null, error: "Ghi chú chi phí không hợp lệ." };
  const description = typeof data.description === "string" && data.description.trim()
    ? data.description.trim()
    : productName ?? note;
  const expense: ActivityExpenseInput = {
    amount: data.amount,
    isCredit,
    supplierName: isCredit && typeof data.supplierName === "string" ? data.supplierName.trim() || null : null,
    dueDate: isCredit && typeof data.dueDate === "string" ? new Date(data.dueDate) : null,
    description,
  };
  return { expense, error: null };
}

async function getHarvestQuarantineWarnings(cycleId: string, harvestedAt: Date) {
  const harvestDay = startOfUtcDay(harvestedAt);
  const endOfHarvestDay = new Date(harvestDay + 86400000 - 1);
  const sprayings = await prisma.farmActivity.findMany({
    where: {
      cycleId,
      type: "SPRAYING",
      deletedAt: null,
      preHarvestDays: { not: null },
      doneAt: { lte: endOfHarvestDay },
    },
    select: { doneAt: true, productName: true, target: true, preHarvestDays: true },
    orderBy: { doneAt: "desc" },
  });
  return sprayings.flatMap((spraying) => {
    const daysSinceSpraying = Math.floor((harvestDay - startOfUtcDay(spraying.doneAt)) / 86400000);
    const preHarvestDays = spraying.preHarvestDays ?? 0;
    if (daysSinceSpraying >= preHarvestDays) return [];
    const eligibleDate = new Date(startOfUtcDay(spraying.doneAt) + preHarvestDays * 86400000);
    return [{
      productName: spraying.productName,
      target: spraying.target,
      sprayedAt: spraying.doneAt,
      daysSinceSpraying,
      preHarvestDays,
      eligibleDate,
    }];
  });
}

async function findCanonicalSupplierName(userId: string, value: string | null) {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  const existing = await prisma.expense.findMany({
    where: { isCredit: true, supplierName: { not: null }, cycle: { farm: { ownerId: userId } } },
    select: { supplierName: true },
  });
  return existing.find((expense) => expense.supplierName && supplierKey(expense.supplierName) === supplierKey(trimmed))?.supplierName?.trim() ?? trimmed;
}

type RelatedCounts = { cycles: number; nights: number; expenses: number; harvests: number; activities: number };
type CycleCounts = { _count: { nights: number; expenses: number; harvests: number; activities: number } };

function summarizeCycleCounts(cycles: CycleCounts[]): RelatedCounts {
  return cycles.reduce((total, cycle) => ({
    cycles: total.cycles + 1,
    nights: total.nights + cycle._count.nights,
    expenses: total.expenses + cycle._count.expenses,
    harvests: total.harvests + cycle._count.harvests,
    activities: total.activities + cycle._count.activities,
  }), { cycles: 0, nights: 0, expenses: 0, harvests: 0, activities: 0 });
}

function hasRelatedRecords(counts: RelatedCounts) {
  return counts.cycles > 0 || counts.nights > 0 || counts.expenses > 0 || counts.harvests > 0 || counts.activities > 0;
}

function farmDeleteMessage(counts: RelatedCounts) {
  return `Còn ${counts.cycles} đợt, ${counts.nights} đêm chong đèn, ${counts.expenses} khoản chi, ${counts.harvests} lần thu hoạch và ${counts.activities} việc chăm vườn. Vui lòng xử lý dữ liệu con trước.`;
}

function cycleDeleteMessage(counts: RelatedCounts) {
  return `Còn ${counts.nights} đêm chong đèn, ${counts.expenses} khoản chi, ${counts.harvests} lần thu hoạch và ${counts.activities} việc chăm vườn. Vui lòng xử lý dữ liệu con trước.`;
}

function parseExpenseSummaryGroupBy(value: unknown): ExpenseSummaryGroupBy | null {
  if (value === undefined) return "category";
  return value === "category" || value === "month" || value === "stage" ? value : null;
}

function expenseMonthKey(date: Date) {
  return date.toISOString().slice(0, 7);
}

function expenseMonthLabel(key: string) {
  const [year, month] = key.split("-");
  return `${month}/${year}`;
}

function buildExpenseSummary(
  cycles: {
    vatPercent: number;
    expenses: {
      id: string;
      category: string;
      amount: number;
      occurredAt: Date;
      isCredit: boolean;
      payments: { amount: number }[];
    }[];
    cycleType: FarmCycleType;
    nights: { status: string; nightDate: Date; kwhConsumed: number; appliedPricePerKwh: number }[];
    activities?: { expenseId: string | null; stage: FarmCycleStage | null }[];
  }[],
  groupBy: ExpenseSummaryGroupBy,
) {
  const lines: ExpenseSummaryLine[] = [];
  const categoryLabels: Record<string, string> = {
    FERTILIZER: "Phân bón",
    PESTICIDE: "Thuốc",
    LABOR: "Công làm",
    OTHER: "Khác",
  };
  const stageLabels: Record<string, string> = {
    RECOVERY: "Phục hồi",
    LIGHTING: "Chong đèn",
    FRUIT_GROWING: "Nuôi trái",
    UNASSIGNED: "Chưa phân giai đoạn",
  };
  for (const cycle of cycles) {
    const activityStages = new Map<string, FarmCycleStage | null>();
    for (const activity of cycle.activities ?? []) {
      if (activity.expenseId && !activityStages.has(activity.expenseId)) {
        activityStages.set(activity.expenseId, activity.stage);
      }
    }
    for (const expense of cycle.expenses) {
      const debt = calculateExpenseDebt(expense);
      const stage = activityStages.get(expense.id);
      const key = groupBy === "category"
        ? expense.category
        : groupBy === "month"
          ? expenseMonthKey(expense.occurredAt)
          : stage ?? "UNASSIGNED";
      lines.push({
        key,
        label: groupBy === "category"
          ? categoryLabels[expense.category] ?? "Khác"
          : groupBy === "month"
            ? expenseMonthLabel(key)
            : stageLabels[key] ?? stageLabels.UNASSIGNED,
        amount: expense.amount,
        paidAmount: debt.paidAmount,
        debtAmount: debt.remainingAmount,
      });
    }

    const activeNights = cycle.cycleType === "NGHICH_VU"
      ? cycle.nights.filter((night) => night.status === "ACTIVE")
      : [];
    if (groupBy === "category") {
      const electricityAmount = calculateElectricityCost(activeNights, cycle.vatPercent);
      if (activeNights.length) {
        lines.push({
          key: "ELECTRICITY",
          label: "Điện",
          amount: electricityAmount,
          paidAmount: electricityAmount,
          debtAmount: 0,
          count: activeNights.length,
        });
      }
    } else if (groupBy === "month") {
      for (const night of activeNights) {
        const key = expenseMonthKey(night.nightDate);
        const amount = night.kwhConsumed * night.appliedPricePerKwh * (1 + cycle.vatPercent / 100);
        lines.push({ key, label: expenseMonthLabel(key), amount, paidAmount: amount, debtAmount: 0 });
      }
    } else if (activeNights.length) {
      const electricityAmount = calculateElectricityCost(activeNights, cycle.vatPercent);
      lines.push({
        key: "UNASSIGNED",
        label: stageLabels.UNASSIGNED,
        amount: electricityAmount,
        paidAmount: electricityAmount,
        debtAmount: 0,
        count: activeNights.length,
      });
    }
  }
  return calculateExpenseSummary(lines, groupBy);
}

// Lấy danh sách vườn của thành viên đang đăng nhập.
router.get("/", async (req, res) => {
  const farms = await prisma.farm.findMany({ where: { ownerId: req.user!.id }, include: { cycles: { orderBy: { startedAt: "desc" } } } });
  res.json(farms);
});

// Trả các tên đại lý đã dùng trong những khoản mua chịu thuộc tài khoản.
router.get("/suppliers", async (req, res) => {
  const expenses = await prisma.expense.findMany({
    where: { isCredit: true, supplierName: { not: null }, cycle: { farm: { ownerId: req.user!.id } } },
    select: { supplierName: true },
  });
  const suppliers = new Map<string, string>();
  for (const expense of expenses) {
    const name = expense.supplierName?.trim();
    if (!name) continue;
    const key = supplierKey(name);
    if (!suppliers.has(key)) suppliers.set(key, name);
  }
  res.json({ suppliers: [...suppliers.values()].sort((first, second) => first.localeCompare(second, "vi")) });
});

// Tổng hợp các khoản mua chịu còn dư nợ, có thể lọc theo vườn hoặc đợt.
router.get("/debts", async (req, res) => {
  const farmId = typeof req.query.farmId === "string" ? req.query.farmId : undefined;
  const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
  if (req.query.farmId !== undefined && !farmId) { res.status(400).json({ message: "Mã vườn không hợp lệ." }); return; }
  if (req.query.cycleId !== undefined && !cycleId) { res.status(400).json({ message: "Mã đợt không hợp lệ." }); return; }
  if (farmId && !(await getFarmForUser(farmId, req.user!.id))) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
  const cycle = cycleId ? await getCycleForUser(cycleId, req.user!.id) : null;
  if (cycleId && !cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  if (farmId && cycle && cycle.farmId !== farmId) { res.status(400).json({ message: "Đợt canh tác không thuộc vườn đã chọn." }); return; }

  const expenses = await prisma.expense.findMany({
    where: {
      isCredit: true,
      cycle: {
        farm: { ownerId: req.user!.id, ...(farmId ? { id: farmId } : {}) },
        ...(cycleId ? { id: cycleId } : {}),
      },
    },
    include: {
      payments: { orderBy: { paidAt: "desc" } },
      cycle: { select: { id: true, name: true, farm: { select: { id: true, name: true } } } },
    },
    orderBy: { occurredAt: "desc" },
  });

  const outstanding = expenses
    .map((expense) => ({ ...expense, ...calculateExpenseDebt(expense) }))
    .filter((expense) => expense.remainingAmount > 0);
  const groups = new Map<string, {
    supplierName: string;
    totalDebt: number;
    expenseCount: number;
    nearestDueDate: Date | null;
    expenses: typeof outstanding;
  }>();

  for (const expense of outstanding) {
    const supplierName = expense.supplierName?.trim() || "Chưa ghi tên";
    const key = expense.supplierName?.trim() ? supplierKey(supplierName) : "__unnamed__";
    let group = groups.get(key);
    if (!group) {
      group = { supplierName, totalDebt: 0, expenseCount: 0, nearestDueDate: null, expenses: [] };
      groups.set(key, group);
    }
    group.totalDebt += expense.remainingAmount;
    group.expenseCount += 1;
    if (expense.dueDate && (!group.nearestDueDate || expense.dueDate < group.nearestDueDate)) {
      group.nearestDueDate = expense.dueDate;
    }
    group.expenses.push(expense);
  }

  const supplierGroups = [...groups.values()].sort((first, second) => second.totalDebt - first.totalDebt);
  res.json({
    totalDebt: outstanding.reduce((total, expense) => total + expense.remainingAmount, 0),
    groups: supplierGroups,
  });
});

// Gợi ý tên phân/thuốc đã dùng gần đây và đơn vị thường dùng.
router.get("/activities/suggestions", async (req, res) => {
  const activities = await prisma.farmActivity.findMany({
    where: {
      deletedAt: null,
      type: { in: ["FERTILIZER", "SPRAYING"] },
      productName: { not: null },
      cycle: { farm: { ownerId: req.user!.id } },
    },
    select: { type: true, productName: true, unit: true, doneAt: true },
    orderBy: { doneAt: "desc" },
    take: 300,
  });
  const grouped = new Map<string, {
    type: FarmActivityType;
    productName: string;
    unitCounts: Map<string, number>;
  }>();
  for (const activity of activities) {
    const productName = activity.productName?.trim();
    if (!productName) continue;
    const key = `${activity.type}:${productKey(productName)}`;
    let suggestion = grouped.get(key);
    if (!suggestion) {
      suggestion = { type: activity.type, productName, unitCounts: new Map() };
      grouped.set(key, suggestion);
    }
    const unit = activity.unit?.trim();
    if (unit) suggestion.unitCounts.set(unit, (suggestion.unitCounts.get(unit) ?? 0) + 1);
  }
  const suggestions = [...grouped.values()].map(({ type, productName, unitCounts }) => ({
    type,
    productName,
    unit: [...unitCounts.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] ?? null,
  }));
  res.json({ suggestions });
});

// Lọc danh sách việc chăm vườn theo đợt, loại việc và khoảng ngày.
router.get("/cycles/:cycleId/activities", async (req, res) => {
  const cycle = await getCycleForUser(req.params.cycleId, req.user!.id);
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  if (req.query.type !== undefined && (typeof req.query.type !== "string" || !isActivityType(req.query.type))) {
    res.status(400).json({ message: "Loại việc chăm vườn không hợp lệ." });
    return;
  }
  if (req.query.stage !== undefined
    && (typeof req.query.stage !== "string" || (req.query.stage !== "UNASSIGNED" && !isCycleStage(req.query.stage)))) {
    res.status(400).json({ message: "Giai đoạn chăm sóc không hợp lệ." });
    return;
  }
  if (req.query.stage === "LIGHTING" && cycle.cycleType === "THUAN_VU") {
    res.status(400).json({ message: "Đợt trái mùa không có giai đoạn chong đèn." });
    return;
  }
  const from = typeof req.query.from === "string" ? req.query.from : undefined;
  const to = typeof req.query.to === "string" ? req.query.to : undefined;
  if ((req.query.from !== undefined && !from) || (req.query.to !== undefined && !to)
    || (from !== undefined && !isValidDate(from)) || (to !== undefined && !isValidDate(to))) {
    res.status(400).json({ message: "Khoảng ngày lọc không hợp lệ." });
    return;
  }
  const fromDate = from ? new Date(`${from.slice(0, 10)}T00:00:00.000Z`) : undefined;
  const toDate = to ? new Date(`${to.slice(0, 10)}T23:59:59.999Z`) : undefined;
  if (fromDate && toDate && fromDate > toDate) { res.status(400).json({ message: "Ngày bắt đầu lọc không được sau ngày kết thúc." }); return; }
  const activities = await prisma.farmActivity.findMany({
    where: {
      cycleId: cycle.id,
      deletedAt: null,
      ...(req.query.type ? { type: req.query.type as FarmActivityType } : {}),
      ...(req.query.stage === "UNASSIGNED" ? { stage: null } : req.query.stage ? { stage: req.query.stage as FarmCycleStage } : {}),
      ...(fromDate || toDate ? { doneAt: { ...(fromDate ? { gte: fromDate } : {}), ...(toDate ? { lte: toDate } : {}) } } : {}),
    },
    include: { expense: { include: { payments: true } } },
    orderBy: [{ doneAt: "desc" }, { createdAt: "desc" }],
  });
  res.json(activities.map((activity) => ({
    ...activity,
    expense: activity.expense ? { ...activity.expense, ...calculateExpenseDebt(activity.expense) } : null,
  })));
});

// Ghi việc chăm vườn và chi phí liên quan trong cùng một giao dịch.
router.post("/cycles/:cycleId/activities", async (req, res) => {
  try {
    const cycle = await getCycleForUser(req.params.cycleId, req.user!.id);
    if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
    const data = req.body as ActivityInput & { expense?: unknown };
    const activityType = data.type;
    if (!isActivityType(activityType)) { res.status(400).json({ message: "Loại việc chăm vườn không hợp lệ." }); return; }
    const doneAt = typeof data.doneAt === "string" ? new Date(data.doneAt) : new Date();
    const validationError = validateActivityInput(data, activityType, cycle.cycleType);
    if (validationError) { res.status(400).json({ message: validationError }); return; }
    const productName = typeof data.productName === "string" ? data.productName.trim() || null : null;
    const note = typeof data.note === "string" ? data.note.trim() || null : null;
    const parsedExpense = parseActivityExpense(data.expense, activityType, productName, note);
    if (parsedExpense.error) { res.status(400).json({ message: parsedExpense.error }); return; }
    const expenseInput = parsedExpense.expense;
    const supplierName = expenseInput?.isCredit
      ? await findCanonicalSupplierName(req.user!.id, expenseInput.supplierName)
      : null;
    const stage = data.stage === undefined
      ? suggestCycleStage(cycle, doneAt)
      : data.stage === null
        ? null
        : data.stage as FarmCycleStage;
    const result = await prisma.$transaction(async (tx) => {
      const expense = expenseInput ? await tx.expense.create({
        data: {
          cycleId: cycle.id,
          category: activityType === "FERTILIZER" ? "FERTILIZER" : "PESTICIDE",
          amount: expenseInput.amount,
          occurredAt: doneAt,
          description: expenseInput.description,
          isCredit: expenseInput.isCredit,
          supplierName,
          dueDate: expenseInput.dueDate,
        },
      }) : null;
      const activity = await tx.farmActivity.create({
        data: {
          cycleId: cycle.id,
          type: activityType,
          doneAt,
          productName,
          quantity: typeof data.quantity === "number" ? data.quantity : null,
          unit: typeof data.unit === "string" ? data.unit.trim() || null : null,
          target: typeof data.target === "string" ? data.target.trim() || null : null,
          preHarvestDays: typeof data.preHarvestDays === "number" ? data.preHarvestDays : null,
          note,
          expenseId: expense?.id ?? null,
          stage,
        },
        include: { expense: true },
      });
      return { activity, expense };
    });
    await recordAudit({
      userId: req.user!.id,
      action: "CREATE",
      entityType: "FarmActivity",
      entityId: result.activity.id,
      description: `Ghi việc chăm vườn ${result.activity.type} ngày ${result.activity.doneAt.toISOString().slice(0, 10)}.`,
    });
    if (result.expense) {
      await recordAudit({
        userId: req.user!.id,
        action: "CREATE",
        entityType: "Expense",
        entityId: result.expense.id,
        description: `Tạo chi phí kèm việc chăm vườn ${result.activity.type}, số tiền ${result.expense.amount}.`,
      });
    }
    res.status(201).json({
      ...result.activity,
      expense: result.activity.expense
        ? { ...result.activity.expense, ...calculateExpenseDebt({ ...result.activity.expense, payments: [] }) }
        : null,
    });
  } catch {
    res.status(400).json({ message: "Không thể ghi việc chăm vườn." });
  }
});

// Sửa thông tin việc chăm vườn; khoản chi liên kết được sửa riêng ở mục Chi phí.
router.patch("/activities/:activityId", async (req, res) => {
  try {
    const activity = await prisma.farmActivity.findFirst({
      where: {
        id: req.params.activityId,
        deletedAt: null,
        cycle: { farm: { ownerId: req.user!.id } },
      },
      include: { cycle: { select: { cycleType: true } } },
    });
    if (!activity) { res.status(404).json({ message: "Không tìm thấy việc chăm vườn." }); return; }
    const data = req.body as ActivityInput & { expense?: unknown };
    if (data.expense !== undefined) { res.status(400).json({ message: "Vui lòng sửa khoản chi riêng trong mục Chi phí." }); return; }
    if (data.type !== undefined && !isActivityType(data.type)) { res.status(400).json({ message: "Loại việc chăm vườn không hợp lệ." }); return; }
    const nextType = (data.type ?? activity.type) as FarmActivityType;
    const validationError = validateActivityInput(data, nextType, activity.cycle.cycleType);
    if (validationError) { res.status(400).json({ message: validationError }); return; }
    if (activity.expenseId && data.type !== undefined && data.type !== activity.type) {
      res.status(400).json({ message: "Không thể đổi loại việc đang liên kết chi phí. Vui lòng sửa khoản chi ở mục Chi phí." });
      return;
    }
    if (Object.keys(data).length === 0) { res.status(400).json({ message: "Chưa có nội dung nào để cập nhật." }); return; }
    const updated = await prisma.farmActivity.update({
      where: { id: activity.id },
      data: {
        ...(data.type !== undefined ? { type: data.type as FarmActivityType } : {}),
        ...(data.doneAt !== undefined ? { doneAt: new Date(data.doneAt as string) } : {}),
        ...(data.productName !== undefined ? { productName: typeof data.productName === "string" ? data.productName.trim() || null : null } : {}),
        ...(data.quantity !== undefined ? { quantity: typeof data.quantity === "number" ? data.quantity : null } : {}),
        ...(data.unit !== undefined ? { unit: typeof data.unit === "string" ? data.unit.trim() || null : null } : {}),
        ...(data.target !== undefined ? { target: typeof data.target === "string" ? data.target.trim() || null : null } : {}),
        ...(data.preHarvestDays !== undefined ? { preHarvestDays: typeof data.preHarvestDays === "number" ? data.preHarvestDays : null } : {}),
        ...(data.note !== undefined ? { note: typeof data.note === "string" ? data.note.trim() || null : null } : {}),
        ...(data.stage !== undefined ? { stage: data.stage as FarmCycleStage | null } : {}),
      },
      include: { expense: { include: { payments: true } } },
    });
    await recordAudit({
      userId: req.user!.id,
      action: "UPDATE",
      entityType: "FarmActivity",
      entityId: updated.id,
      description: `Cập nhật việc chăm vườn ${updated.type} ngày ${updated.doneAt.toISOString().slice(0, 10)}.`,
    });
    res.json({
      ...updated,
      expense: updated.expense ? { ...updated.expense, ...calculateExpenseDebt(updated.expense) } : null,
    });
  } catch {
    res.status(400).json({ message: "Không thể cập nhật việc chăm vườn." });
  }
});

// Xóa mềm việc chăm vườn; chỉ xóa chi phí khi người dùng gửi xác nhận rõ ràng.
router.delete("/activities/:activityId", async (req, res) => {
  try {
    const { deleteExpense } = req.body as { deleteExpense?: unknown };
    if (deleteExpense !== undefined && typeof deleteExpense !== "boolean") {
      res.status(400).json({ message: "Lựa chọn xóa khoản chi không hợp lệ." });
      return;
    }
    const result = await prisma.$transaction(async (tx) => {
      const activity = await tx.farmActivity.findFirst({
        where: {
          id: req.params.activityId,
          deletedAt: null,
          cycle: { farm: { ownerId: req.user!.id } },
        },
        include: { expense: { include: { payments: true } } },
      });
      if (!activity) return { kind: "not-found" as const };
      const deletedExpense = Boolean(deleteExpense && activity.expenseId);
      if (deletedExpense && activity.expenseId) {
        await tx.expense.delete({ where: { id: activity.expenseId } });
      }
      await tx.farmActivity.update({
        where: { id: activity.id },
        data: { deletedAt: new Date(), ...(deletedExpense ? { expenseId: null } : {}) },
      });
      return {
        kind: "deleted" as const,
        activity,
        deletedExpense,
        deletedPaymentCount: deletedExpense ? activity.expense?.payments.length ?? 0 : 0,
      };
    }, { isolationLevel: "Serializable" });
    if (result.kind === "not-found") { res.status(404).json({ message: "Không tìm thấy việc chăm vườn." }); return; }
    await recordAudit({
      userId: req.user!.id,
      action: "DELETE",
      entityType: "FarmActivity",
      entityId: result.activity.id,
      description: `Xóa việc chăm vườn ${result.activity.type} ngày ${result.activity.doneAt.toISOString().slice(0, 10)}${result.deletedExpense ? " và khoản chi liên kết" : ""}.`,
      metadata: { deletedExpense: result.deletedExpense, deletedPaymentCount: result.deletedPaymentCount },
    });
    res.json({ deleted: true, deletedExpense: result.deletedExpense, deletedPaymentCount: result.deletedPaymentCount });
  } catch {
    res.status(500).json({ message: "Không thể xóa việc chăm vườn. Vui lòng thử lại." });
  }
});

// Tạo một vườn mới từ dữ liệu người dùng gửi lên.
router.post("/", async (req, res) => {
  try {
    const data = req.body as { name?: unknown; areaM2?: unknown; description?: unknown };
    if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 120) {
      res.status(400).json({ message: "Tên vườn là bắt buộc và không quá 120 ký tự." });
      return;
    }
    if (data.areaM2 !== undefined && data.areaM2 !== null && !isNonNegativeNumber(data.areaM2)) {
      res.status(400).json({ message: "Diện tích vườn phải là số không âm." });
      return;
    }
    if (!isOptionalString(data.description, 1000)) {
      res.status(400).json({ message: "Ghi chú vườn không hợp lệ." });
      return;
    }
    const farm = await prisma.farm.create({
      data: {
        ownerId: req.user!.id,
        name: data.name.trim(),
        areaM2: typeof data.areaM2 === "number" ? data.areaM2 : data.areaM2 === null ? null : undefined,
        description: typeof data.description === "string" ? data.description : data.description === null ? null : undefined,
      },
    });
    await recordAudit({ userId: req.user!.id, action: "CREATE", entityType: "Farm", entityId: farm.id, description: `Tạo vườn "${farm.name}".` });
    res.status(201).json(farm);
  } catch { res.status(500).json({ message: "Không thể tạo vườn." }); }
});

// Kiểm tra dữ liệu con trước khi cho phép xóa vườn.
router.get("/:farmId/deletion-check", async (req, res) => {
  const farm = await prisma.farm.findFirst({
    where: { id: req.params.farmId, ownerId: req.user!.id },
    select: {
      cycles: {
        select: {
          _count: {
            select: {
              nights: true,
              expenses: true,
              harvests: true,
              activities: { where: { deletedAt: null } },
            },
          },
        },
      },
    },
  });
  if (!farm) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
  const counts = summarizeCycleCounts(farm.cycles);
  res.json({ canDelete: !hasRelatedRecords(counts), counts });
});

// Xem chi tiết vườn và danh sách đợt canh tác.
router.get("/:farmId", async (req, res) => {
  const farm = await prisma.farm.findFirst({
    where: { id: req.params.farmId, ownerId: req.user!.id },
    include: { cycles: { orderBy: { startedAt: "desc" } } },
  });
  if (!farm) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
  res.json(farm);
});

// Cập nhật tên, diện tích hoặc mô tả vườn.
router.patch("/:farmId", async (req, res) => {
  try {
    const farm = await getFarmForUser(req.params.farmId, req.user!.id);
    if (!farm) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
    const { name, areaM2, description } = req.body as { name?: string; areaM2?: number | null; description?: string | null };
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 120)) { res.status(400).json({ message: "Tên vườn phải có nội dung và không quá 120 ký tự." }); return; }
    if (areaM2 !== undefined && areaM2 !== null && !isNonNegativeNumber(areaM2)) { res.status(400).json({ message: "Diện tích vườn phải là số không âm." }); return; }
    if (!isOptionalString(description, 1000)) { res.status(400).json({ message: "Ghi chú vườn không hợp lệ." }); return; }
    const updated = await prisma.farm.update({
      where: { id: farm.id },
      data: {
        ...(name !== undefined ? { name: name.trim() } : {}),
        ...(areaM2 !== undefined ? { areaM2 } : {}),
        ...(description !== undefined ? { description } : {}),
      },
    });
    await recordAudit({ userId: req.user!.id, action: "UPDATE", entityType: "Farm", entityId: updated.id, description: `Cập nhật vườn "${updated.name}".` });
    res.json(updated);
  } catch { res.status(400).json({ message: "Không thể cập nhật vườn." }); }
});

// Chỉ xóa vườn không còn đợt canh tác hoặc dữ liệu liên quan.
router.delete("/:farmId", async (req, res) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const farm = await tx.farm.findFirst({
        where: { id: req.params.farmId, ownerId: req.user!.id },
        select: {
          id: true,
          name: true,
          cycles: {
            select: {
              _count: {
                select: {
                  nights: true,
                  expenses: true,
                  harvests: true,
                  activities: { where: { deletedAt: null } },
                },
              },
            },
          },
        },
      });
      if (!farm) return { kind: "not-found" as const };
      const counts = summarizeCycleCounts(farm.cycles);
      if (hasRelatedRecords(counts)) return { kind: "blocked" as const, counts };
      await tx.farm.delete({ where: { id: farm.id } });
      return { kind: "deleted" as const, farm };
    }, { isolationLevel: "Serializable" });
    if (result.kind === "not-found") { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
    if (result.kind === "blocked") { res.status(409).json({ message: farmDeleteMessage(result.counts), counts: result.counts }); return; }
    await recordAudit({ userId: req.user!.id, action: "DELETE", entityType: "Farm", entityId: result.farm.id, description: `Xóa vườn "${result.farm.name}".` });
    res.status(204).send();
  } catch { res.status(500).json({ message: "Không thể xóa vườn. Vui lòng thử lại." }); }
});

// Tạo đợt canh tác và ghi nhận thông số dùng để tính điện.
router.post("/:farmId/cycles", async (req, res) => {
  try {
    if (!(await getFarmForUser(req.params.farmId, req.user!.id))) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
    const data = req.body as {
      name?: unknown;
      cycleType?: unknown;
      startedAt?: unknown;
      lightingStartDate?: unknown;
      budDate?: unknown;
      bloomDate?: unknown;
      expectedHarvestDate?: unknown;
      actualHarvestDate?: unknown;
      bulbCount?: unknown;
      bulbWattage?: unknown;
      hoursPerNight?: unknown;
      appliedPricePerKwh?: unknown;
      vatPercent?: unknown;
      estimatedYieldKg?: unknown;
    };
    const cycleType = data.cycleType ?? "NGHICH_VU";
    if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 120) {
      res.status(400).json({ message: "Tên đợt canh tác là bắt buộc và không quá 120 ký tự." });
      return;
    }
    if (!isCycleType(cycleType)) { res.status(400).json({ message: "Loại đợt canh tác không hợp lệ." }); return; }
    if (data.startedAt !== undefined && (typeof data.startedAt !== "string" || !isValidDate(data.startedAt))) {
      res.status(400).json({ message: "Ngày bắt đầu đợt không hợp lệ." });
      return;
    }
    if (![data.lightingStartDate, data.budDate, data.bloomDate, data.expectedHarvestDate, data.actualHarvestDate].every(isOptionalDate)) {
      res.status(400).json({ message: "Một trong các mốc thời gian của đợt không hợp lệ." });
      return;
    }
    if (cycleType === "THUAN_VU" && data.lightingStartDate != null) {
      res.status(400).json({ message: "Vụ trái mùa không có mốc chong đèn." });
      return;
    }
    if (!isNonNegativeNumber(data.estimatedYieldKg)) {
      res.status(400).json({ message: "Sản lượng dự kiến phải là số không âm." });
      return;
    }
    if (data.appliedPricePerKwh !== undefined && !isNonNegativeNumber(data.appliedPricePerKwh)) {
      res.status(400).json({ message: "Giá điện không được âm." });
      return;
    }
    if (data.vatPercent !== undefined && (!isNonNegativeNumber(data.vatPercent) || data.vatPercent > 100)) {
      res.status(400).json({ message: "Thuế điện phải từ 0 đến 100 phần trăm." });
      return;
    }
    const lightingError = validateCycleLightingConfig(
      cycleType,
      data.bulbCount,
      data.bulbWattage,
      data.hoursPerNight,
      data.appliedPricePerKwh,
    );
    if (lightingError) { res.status(400).json({ message: lightingError }); return; }
    const cycle = await prisma.farmCycle.create({
      data: {
        farmId: req.params.farmId,
        name: data.name.trim(),
        cycleType,
        startedAt: typeof data.startedAt === "string" ? new Date(data.startedAt) : new Date(),
        lightingStartDate: typeof data.lightingStartDate === "string" ? new Date(data.lightingStartDate) : null,
        budDate: typeof data.budDate === "string" ? new Date(data.budDate) : null,
        bloomDate: typeof data.bloomDate === "string" ? new Date(data.bloomDate) : null,
        expectedHarvestDate: typeof data.expectedHarvestDate === "string" ? new Date(data.expectedHarvestDate) : null,
        actualHarvestDate: typeof data.actualHarvestDate === "string" ? new Date(data.actualHarvestDate) : null,
        bulbCount: typeof data.bulbCount === "number" ? data.bulbCount : null,
        bulbWattage: typeof data.bulbWattage === "number" ? data.bulbWattage : null,
        hoursPerNight: typeof data.hoursPerNight === "number" ? data.hoursPerNight : null,
        appliedPricePerKwh: typeof data.appliedPricePerKwh === "number" ? data.appliedPricePerKwh : 0,
        vatPercent: typeof data.vatPercent === "number" ? data.vatPercent : 0,
        estimatedYieldKg: data.estimatedYieldKg,
      },
    });
    await recordAudit({ userId: req.user!.id, action: "CREATE", entityType: "FarmCycle", entityId: cycle.id, description: `Tạo đợt canh tác "${cycle.name}".` });
    res.status(201).json({ ...cycle, timelineWarnings: getCycleTimelineWarnings(cycle) });
  } catch { res.status(400).json({ message: "Dữ liệu đợt canh tác không hợp lệ." }); }
});

// Xem chi tiết đợt canh tác cùng toàn bộ dữ liệu liên quan.
router.get("/cycles/:cycleId", async (req, res) => {
  const cycle = await prisma.farmCycle.findFirst({
    where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } },
    include: {
      nights: { orderBy: { nightDate: "asc" } },
      expenses: { orderBy: { occurredAt: "asc" } },
      harvests: { orderBy: { harvestedAt: "asc" } },
      activities: { where: { deletedAt: null }, orderBy: { doneAt: "desc" } },
    },
  });
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  res.json(cycle);
});

// Kiểm tra đêm, chi phí và thu hoạch trước khi cho phép xóa đợt.
router.get("/cycles/:cycleId/deletion-check", async (req, res) => {
  const cycle = await prisma.farmCycle.findFirst({
    where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } },
    select: { _count: { select: { nights: true, expenses: true, harvests: true, activities: { where: { deletedAt: null } } } } },
  });
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  const counts: RelatedCounts = { cycles: 0, ...cycle._count };
  res.json({ canDelete: !hasRelatedRecords(counts), counts });
});

// Cập nhật thông tin hoặc cấu hình đợt canh tác.
router.patch("/cycles/:cycleId", async (req, res) => {
  try {
    const cycle = await getCycleForUser(req.params.cycleId, req.user!.id);
    if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
    const data = req.body as {
      name?: unknown;
      cycleType?: unknown;
      startedAt?: unknown;
      endedAt?: unknown;
      lightingStartDate?: unknown;
      budDate?: unknown;
      bloomDate?: unknown;
      expectedHarvestDate?: unknown;
      actualHarvestDate?: unknown;
      status?: unknown;
      bulbCount?: unknown;
      bulbWattage?: unknown;
      hoursPerNight?: unknown;
      appliedPricePerKwh?: unknown;
      vatPercent?: unknown;
      estimatedYieldKg?: unknown;
    };
    if (data.name !== undefined && (typeof data.name !== "string" || !data.name.trim() || data.name.length > 120)) {
      res.status(400).json({ message: "Tên đợt canh tác phải có nội dung và không quá 120 ký tự." });
      return;
    }
    if (data.cycleType !== undefined && !isCycleType(data.cycleType)) { res.status(400).json({ message: "Loại đợt canh tác không hợp lệ." }); return; }
    const cycleType = isCycleType(data.cycleType) ? data.cycleType : cycle.cycleType;
    if (data.status !== undefined && !isCycleStatus(data.status)) { res.status(400).json({ message: "Trạng thái đợt không hợp lệ." }); return; }
    if (data.startedAt !== undefined && (typeof data.startedAt !== "string" || !isValidDate(data.startedAt))) { res.status(400).json({ message: "Ngày bắt đầu đợt không hợp lệ." }); return; }
    if (data.endedAt !== undefined && data.endedAt !== null && (typeof data.endedAt !== "string" || !isValidDate(data.endedAt))) { res.status(400).json({ message: "Ngày kết thúc đợt không hợp lệ." }); return; }
    const timelineDates = [data.lightingStartDate, data.budDate, data.bloomDate, data.expectedHarvestDate, data.actualHarvestDate];
    if (!timelineDates.every(isOptionalDate)) { res.status(400).json({ message: "Một trong các mốc thời gian của đợt không hợp lệ." }); return; }
    if (cycleType === "THUAN_VU" && data.lightingStartDate != null) {
      res.status(400).json({ message: "Vụ trái mùa không có mốc chong đèn." });
      return;
    }
    const startedAt = data.startedAt === undefined ? cycle.startedAt : new Date(data.startedAt as string);
    if (typeof data.endedAt === "string" && new Date(data.endedAt) < startedAt) { res.status(400).json({ message: "Ngày kết thúc không được trước ngày bắt đầu." }); return; }
    if (data.estimatedYieldKg !== undefined && !isNonNegativeNumber(data.estimatedYieldKg)) { res.status(400).json({ message: "Sản lượng dự kiến phải là số không âm." }); return; }
    if (data.vatPercent !== undefined && (!isNonNegativeNumber(data.vatPercent) || data.vatPercent > 100)) { res.status(400).json({ message: "Thuế điện phải từ 0 đến 100 phần trăm." }); return; }
    const nextBulbCount = data.bulbCount === undefined ? cycle.bulbCount : data.bulbCount;
    const nextBulbWattage = data.bulbWattage === undefined ? cycle.bulbWattage : data.bulbWattage;
    const nextHoursPerNight = data.hoursPerNight === undefined ? cycle.hoursPerNight : data.hoursPerNight;
    const nextPricePerKwh = data.appliedPricePerKwh === undefined ? cycle.appliedPricePerKwh : data.appliedPricePerKwh;
    const lightingError = validateCycleLightingConfig(cycleType, nextBulbCount, nextBulbWattage, nextHoursPerNight, nextPricePerKwh);
    if (lightingError) { res.status(400).json({ message: lightingError }); return; }
    if (cycleType === "THUAN_VU" && cycle.cycleType !== "THUAN_VU") {
      const nightCount = await prisma.electricityNight.count({ where: { cycleId: cycle.id } });
      if (nightCount > 0) {
        res.status(409).json({ message: "Đợt này đã có đêm chong đèn nên chưa thể đổi sang vụ trái mùa." });
        return;
      }
    }
    if (cycleType === "THUAN_VU") {
      const lightingActivityCount = await prisma.farmActivity.count({
        where: { cycleId: cycle.id, deletedAt: null, stage: "LIGHTING" },
      });
      if (lightingActivityCount > 0) {
        res.status(409).json({ message: "Đợt này còn việc gắn giai đoạn chong đèn. Vui lòng đổi giai đoạn của các việc đó trước." });
        return;
      }
    }
    if (data.actualHarvestDate !== undefined) {
      const harvestCount = await prisma.harvest.count({ where: { cycleId: cycle.id } });
      if (harvestCount > 0) {
        res.status(409).json({ message: "Ngày thu hoạch thực tế được đồng bộ từ lần thu hoạch gần nhất." });
        return;
      }
    }

    const updated = await prisma.farmCycle.update({
      where: { id: cycle.id },
      data: {
        ...(data.name !== undefined ? { name: data.name.trim() } : {}),
        ...(data.cycleType !== undefined ? { cycleType } : {}),
        ...(data.startedAt !== undefined ? { startedAt: new Date(data.startedAt as string) } : {}),
        ...(data.endedAt !== undefined ? { endedAt: typeof data.endedAt === "string" ? new Date(data.endedAt) : null } : {}),
        ...(data.lightingStartDate !== undefined || cycleType === "THUAN_VU"
          ? { lightingStartDate: typeof data.lightingStartDate === "string" ? new Date(data.lightingStartDate) : null }
          : {}),
        ...(data.budDate !== undefined ? { budDate: typeof data.budDate === "string" ? new Date(data.budDate) : null } : {}),
        ...(data.bloomDate !== undefined ? { bloomDate: typeof data.bloomDate === "string" ? new Date(data.bloomDate) : null } : {}),
        ...(data.expectedHarvestDate !== undefined ? { expectedHarvestDate: typeof data.expectedHarvestDate === "string" ? new Date(data.expectedHarvestDate) : null } : {}),
        ...(data.actualHarvestDate !== undefined ? { actualHarvestDate: typeof data.actualHarvestDate === "string" ? new Date(data.actualHarvestDate) : null } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.bulbCount !== undefined ? { bulbCount: data.bulbCount as number | null } : {}),
        ...(data.bulbWattage !== undefined ? { bulbWattage: data.bulbWattage as number | null } : {}),
        ...(data.hoursPerNight !== undefined ? { hoursPerNight: data.hoursPerNight as number | null } : {}),
        ...(data.appliedPricePerKwh !== undefined ? { appliedPricePerKwh: data.appliedPricePerKwh as number } : {}),
        ...(data.vatPercent !== undefined ? { vatPercent: data.vatPercent as number } : {}),
        ...(data.estimatedYieldKg !== undefined ? { estimatedYieldKg: data.estimatedYieldKg as number } : {}),
      },
    });

    if (updated.cycleType === "NGHICH_VU"
      && (data.bulbCount !== undefined || data.bulbWattage !== undefined || data.hoursPerNight !== undefined)) {
      if (updated.bulbCount === null || updated.bulbWattage === null || updated.hoursPerNight === null) {
        res.status(400).json({ message: "Cần nhập đủ thông số chong đèn trước khi cập nhật các đêm." });
        return;
      }
      await prisma.electricityNight.updateMany({
        where: { cycleId: cycle.id },
        data: { kwhConsumed: calculateNightKwh(updated.bulbCount, updated.bulbWattage, updated.hoursPerNight) },
      });
    }
    if (data.appliedPricePerKwh !== undefined) {
      await prisma.electricityNight.updateMany({
        where: { cycleId: cycle.id },
        data: { appliedPricePerKwh: updated.appliedPricePerKwh },
      });
    }
    await recordAudit({ userId: req.user!.id, action: "UPDATE", entityType: "FarmCycle", entityId: updated.id, description: `Cập nhật đợt canh tác "${updated.name}".` });
    res.json({ ...updated, timelineWarnings: getCycleTimelineWarnings(updated) });
  } catch { res.status(400).json({ message: "Không thể cập nhật đợt canh tác." }); }
});

// Chỉ xóa đợt canh tác không còn đêm, chi phí hoặc thu hoạch.
router.delete("/cycles/:cycleId", async (req, res) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const cycle = await tx.farmCycle.findFirst({
        where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } },
        select: {
          id: true,
          name: true,
          _count: {
            select: {
              nights: true,
              expenses: true,
              harvests: true,
              activities: { where: { deletedAt: null } },
            },
          },
        },
      });
      if (!cycle) return { kind: "not-found" as const };
      const counts: RelatedCounts = { cycles: 0, ...cycle._count };
      if (hasRelatedRecords(counts)) return { kind: "blocked" as const, counts };
      await tx.farmCycle.delete({ where: { id: cycle.id } });
      return { kind: "deleted" as const, cycle };
    }, { isolationLevel: "Serializable" });
    if (result.kind === "not-found") { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
    if (result.kind === "blocked") { res.status(409).json({ message: cycleDeleteMessage(result.counts), counts: result.counts }); return; }
    await recordAudit({ userId: req.user!.id, action: "DELETE", entityType: "FarmCycle", entityId: result.cycle.id, description: `Xóa đợt canh tác "${result.cycle.name}".` });
    res.status(204).send();
  } catch { res.status(500).json({ message: "Không thể xóa đợt canh tác. Vui lòng thử lại." }); }
});

// Ghi nhận một đêm chiếu sáng và tự tính kWh theo công thức nghiệp vụ.
router.post("/cycles/:cycleId/nights", async (req, res) => {
  try {
    const { nightDate, status } = req.body as { nightDate?: string; status?: "ACTIVE" | "COMPLETED" | "CANCELLED" };
    const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } } });
    if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
    if (cycle.cycleType === "THUAN_VU") {
      res.status(400).json({ message: "Vụ trái mùa không ghi đêm chong đèn." });
      return;
    }
    if (cycle.bulbCount === null || cycle.bulbWattage === null || cycle.hoursPerNight === null) {
      res.status(400).json({ message: "Đợt này chưa có đủ thông số chong đèn." });
      return;
    }
    if (!nightDate || !isValidDate(nightDate)) { res.status(400).json({ message: "Ngày chong đèn không hợp lệ." }); return; }
    if (status !== undefined && !["ACTIVE", "COMPLETED", "CANCELLED"].includes(status)) {
      res.status(400).json({ message: "Trạng thái đêm không hợp lệ." });
      return;
    }
    const night = await prisma.electricityNight.create({ data: { cycleId: cycle.id, nightDate: new Date(nightDate), status, kwhConsumed: calculateNightKwh(cycle.bulbCount, cycle.bulbWattage, cycle.hoursPerNight), appliedPricePerKwh: cycle.appliedPricePerKwh } });
    await recordAudit({ userId: req.user!.id, action: "CREATE", entityType: "ElectricityNight", entityId: night.id, description: `Ghi nhận đêm chong đèn ngày ${night.nightDate.toISOString().slice(0, 10)}.` });
    res.status(201).json(night);
  } catch { res.status(400).json({ message: "Không thể ghi nhận đêm chiếu sáng." }); }
});

// Cập nhật ngày, trạng thái, kWh hoặc giá điện của một đêm.
router.patch("/cycles/:cycleId/nights/:nightId", async (req, res) => {
  try {
    const { nightDate, status, kwhConsumed, appliedPricePerKwh } = req.body as {
      nightDate?: string;
      status?: "ACTIVE" | "COMPLETED" | "CANCELLED";
      kwhConsumed?: number;
      appliedPricePerKwh?: number;
    };
    if (status !== undefined && !["ACTIVE", "COMPLETED", "CANCELLED"].includes(status)) {
      res.status(400).json({ message: "Trạng thái đêm không hợp lệ." });
      return;
    }
    if (nightDate !== undefined && !isValidDate(nightDate)) {
      res.status(400).json({ message: "Ngày chong đèn không hợp lệ." });
      return;
    }
    if (kwhConsumed !== undefined && !isNonNegativeNumber(kwhConsumed)) {
      res.status(400).json({ message: "Điện năng tiêu thụ không được âm." });
      return;
    }
    if (appliedPricePerKwh !== undefined && !isNonNegativeNumber(appliedPricePerKwh)) {
      res.status(400).json({ message: "Giá điện không được âm." });
      return;
    }
    const night = await prisma.electricityNight.findFirst({
      where: {
        id: req.params.nightId,
        cycleId: req.params.cycleId,
        cycle: { farm: { ownerId: req.user!.id } },
      },
      include: { cycle: { select: { cycleType: true } } },
    });
    if (!night) {
      res.status(404).json({ message: "Không tìm thấy đêm chong đèn." });
      return;
    }
    if (night.cycle.cycleType === "THUAN_VU") {
      res.status(400).json({ message: "Vụ trái mùa không ghi đêm chong đèn." });
      return;
    }
    const updatedNight = await prisma.electricityNight.update({
      where: { id: night.id },
      data: {
        ...(nightDate !== undefined ? { nightDate: new Date(nightDate) } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(kwhConsumed !== undefined ? { kwhConsumed } : {}),
        ...(appliedPricePerKwh !== undefined ? { appliedPricePerKwh } : {}),
      },
    });
    await recordAudit({ userId: req.user!.id, action: "UPDATE", entityType: "ElectricityNight", entityId: updatedNight.id, description: `Cập nhật đêm chong đèn ngày ${updatedNight.nightDate.toISOString().slice(0, 10)}.` });
    res.json(updatedNight);
  } catch {
    res.status(400).json({ message: "Không thể cập nhật đêm chong đèn." });
  }
});

// Xóa một đêm chong đèn.
router.delete("/cycles/:cycleId/nights/:nightId", async (req, res) => {
  const night = await prisma.electricityNight.findFirst({
    where: { id: req.params.nightId, cycleId: req.params.cycleId, cycle: { farm: { ownerId: req.user!.id } } },
  });
  if (!night) { res.status(404).json({ message: "Không tìm thấy đêm chong đèn." }); return; }
  await prisma.electricityNight.delete({ where: { id: night.id } });
  await recordAudit({ userId: req.user!.id, action: "DELETE", entityType: "ElectricityNight", entityId: night.id, description: `Xóa đêm chong đèn ngày ${night.nightDate.toISOString().slice(0, 10)}.` });
  res.status(204).send();
});

// Danh sách đêm chong đèn của một đợt.
router.get("/cycles/:cycleId/nights", async (req, res) => {
  const cycle = await getCycleForUser(req.params.cycleId, req.user!.id);
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  const nights = await prisma.electricityNight.findMany({ where: { cycleId: cycle.id }, orderBy: { nightDate: "asc" } });
  res.json(nights);
});

// Ghi nhận chi phí vật tư, thuốc, nhân công hoặc chi phí khác.
router.post("/cycles/:cycleId/expenses", async (req, res) => {
  try {
    const data = req.body as {
      category?: "FERTILIZER" | "PESTICIDE" | "LABOR" | "OTHER";
      amount?: number;
      occurredAt?: string;
      description?: string | null;
      isCredit?: boolean;
      supplierName?: string | null;
      dueDate?: string | null;
    };
    const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } } });
    if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
    if (!data.category || !["FERTILIZER", "PESTICIDE", "LABOR", "OTHER"].includes(data.category)) { res.status(400).json({ message: "Nhóm chi phí không hợp lệ." }); return; }
    if (!isPositiveNumber(data.amount)) { res.status(400).json({ message: "Số tiền chi phí phải lớn hơn 0." }); return; }
    if (data.occurredAt !== undefined && !isValidDate(data.occurredAt)) { res.status(400).json({ message: "Ngày chi không hợp lệ." }); return; }
    if (data.description !== undefined && data.description !== null && typeof data.description !== "string") { res.status(400).json({ message: "Ghi chú chi phí không hợp lệ." }); return; }
    const isCredit = data.isCredit ?? false;
    if (typeof isCredit !== "boolean") { res.status(400).json({ message: "Trạng thái mua chịu không hợp lệ." }); return; }
    if (isCredit && data.supplierName !== undefined && data.supplierName !== null && typeof data.supplierName !== "string") { res.status(400).json({ message: "Tên đại lý không hợp lệ." }); return; }
    if (isCredit && data.dueDate !== undefined && data.dueDate !== null && !isValidDate(data.dueDate)) { res.status(400).json({ message: "Hạn trả không hợp lệ." }); return; }
    const supplierName = isCredit ? await findCanonicalSupplierName(req.user!.id, data.supplierName ?? null) : null;
    const expense = await prisma.expense.create({
      data: {
        cycleId: cycle.id,
        category: data.category,
        amount: data.amount,
        occurredAt: data.occurredAt ? new Date(data.occurredAt) : new Date(),
        description: data.description,
        isCredit,
        supplierName,
        dueDate: isCredit && data.dueDate ? new Date(data.dueDate) : null,
      },
    });
    await recordAudit({ userId: req.user!.id, action: "CREATE", entityType: "Expense", entityId: expense.id, description: `Ghi nhận chi phí ${expense.category} số tiền ${expense.amount}.` });
    res.status(201).json({ ...expense, ...calculateExpenseDebt({ ...expense, payments: [] }) });
  } catch { res.status(400).json({ message: "Không thể ghi nhận chi phí." }); }
});

// Danh sách chi phí của một đợt canh tác.
router.get("/cycles/:cycleId/expenses", async (req, res) => {
  const cycle = await getCycleForUser(req.params.cycleId, req.user!.id);
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  const expenses = await prisma.expense.findMany({
    where: { cycleId: cycle.id },
    include: { payments: true },
    orderBy: { occurredAt: "asc" },
  });
  res.json(expenses.map((expense) => ({ ...expense, ...calculateExpenseDebt(expense) })));
});

// Cập nhật một khoản chi phí.
router.patch("/cycles/:cycleId/expenses/:expenseId", async (req, res) => {
  try {
    const data = req.body as {
      category?: "FERTILIZER" | "PESTICIDE" | "LABOR" | "OTHER";
      amount?: number;
      occurredAt?: string;
      description?: string | null;
      isCredit?: boolean;
      supplierName?: string | null;
      dueDate?: string | null;
    };
    if (data.category !== undefined && !["FERTILIZER", "PESTICIDE", "LABOR", "OTHER"].includes(data.category)) { res.status(400).json({ message: "Nhóm chi phí không hợp lệ." }); return; }
    if (data.amount !== undefined && !isPositiveNumber(data.amount)) { res.status(400).json({ message: "Số tiền chi phí phải lớn hơn 0." }); return; }
    if (data.occurredAt !== undefined && !isValidDate(data.occurredAt)) { res.status(400).json({ message: "Ngày chi không hợp lệ." }); return; }
    if (data.description !== undefined && data.description !== null && typeof data.description !== "string") { res.status(400).json({ message: "Ghi chú chi phí không hợp lệ." }); return; }
    if (data.isCredit !== undefined && typeof data.isCredit !== "boolean") { res.status(400).json({ message: "Trạng thái mua chịu không hợp lệ." }); return; }
    if (data.isCredit !== false && data.supplierName !== undefined && data.supplierName !== null && typeof data.supplierName !== "string") { res.status(400).json({ message: "Tên đại lý không hợp lệ." }); return; }
    if (data.isCredit !== false && data.dueDate !== undefined && data.dueDate !== null && !isValidDate(data.dueDate)) { res.status(400).json({ message: "Hạn trả không hợp lệ." }); return; }

    const normalizedSupplierName = data.isCredit === false || data.supplierName === undefined
      ? undefined
      : await findCanonicalSupplierName(req.user!.id, data.supplierName);
    const result = await prisma.$transaction(async (tx) => {
      const expense = await tx.expense.findFirst({
        where: { id: req.params.expenseId, cycleId: req.params.cycleId, cycle: { farm: { ownerId: req.user!.id } } },
        include: { payments: true },
      });
      if (!expense) return { kind: "not-found" as const };
      if (data.isCredit === false && expense.payments.length > 0) return { kind: "has-payments" as const };
      if (expense.isCredit && data.amount !== undefined) {
        const { paidAmount } = calculateExpenseDebt(expense);
        if (data.amount < paidAmount) return { kind: "amount-too-small" as const, paidAmount };
      }

      const isCredit = data.isCredit ?? expense.isCredit;
      const updated = await tx.expense.update({
        where: { id: expense.id },
        include: { payments: true },
        data: {
          ...(data.category !== undefined ? { category: data.category } : {}),
          ...(data.amount !== undefined ? { amount: data.amount } : {}),
          ...(data.occurredAt !== undefined ? { occurredAt: new Date(data.occurredAt) } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.isCredit !== undefined ? { isCredit } : {}),
          ...(isCredit ? {
            ...(normalizedSupplierName !== undefined ? { supplierName: normalizedSupplierName } : {}),
            ...(data.dueDate !== undefined ? { dueDate: data.dueDate ? new Date(data.dueDate) : null } : {}),
          } : { supplierName: null, dueDate: null }),
        },
      });
      return { kind: "updated" as const, updated };
    }, { isolationLevel: "Serializable" });
    if (result.kind === "not-found") { res.status(404).json({ message: "Không tìm thấy chi phí." }); return; }
    if (result.kind === "has-payments") { res.status(409).json({ message: "Không thể chuyển sang trả ngay vì khoản này đã có lần thanh toán." }); return; }
    if (result.kind === "amount-too-small") { res.status(400).json({ message: `Số tiền mua không được thấp hơn số đã trả (${result.paidAmount}).` }); return; }
    const updated = result.updated;
    await recordAudit({ userId: req.user!.id, action: "UPDATE", entityType: "Expense", entityId: updated.id, description: `Cập nhật chi phí ${updated.category}.` });
    res.json({ ...updated, ...calculateExpenseDebt(updated) });
  } catch { res.status(400).json({ message: "Không thể cập nhật chi phí." }); }
});

// Xóa một khoản chi phí.
router.delete("/cycles/:cycleId/expenses/:expenseId", async (req, res) => {
  const expense = await prisma.expense.findFirst({
    where: { id: req.params.expenseId, cycleId: req.params.cycleId, cycle: { farm: { ownerId: req.user!.id } } },
  });
  if (!expense) { res.status(404).json({ message: "Không tìm thấy chi phí." }); return; }
  await prisma.expense.delete({ where: { id: expense.id } });
  await recordAudit({ userId: req.user!.id, action: "DELETE", entityType: "Expense", entityId: expense.id, description: `Xóa chi phí ${expense.category} số tiền ${expense.amount}.` });
  res.status(204).send();
});

// Ghi nhận một lần thanh toán cho khoản mua chịu.
router.post("/cycles/:cycleId/expenses/:expenseId/payments", async (req, res) => {
  try {
    const data = req.body as { amount?: number; paidAt?: string; note?: string | null };
    if (!isPositiveNumber(data.amount)) { res.status(400).json({ message: "Số tiền trả phải lớn hơn 0." }); return; }
    const paymentAmount = data.amount;
    if (data.paidAt !== undefined && !isValidDate(data.paidAt)) { res.status(400).json({ message: "Ngày trả không hợp lệ." }); return; }
    if (data.note !== undefined && data.note !== null && typeof data.note !== "string") { res.status(400).json({ message: "Ghi chú thanh toán không hợp lệ." }); return; }

    const result = await prisma.$transaction(async (tx) => {
      const expense = await tx.expense.findFirst({
        where: {
          id: req.params.expenseId,
          cycleId: req.params.cycleId,
          cycle: { farm: { ownerId: req.user!.id } },
        },
        include: { payments: true },
      });
      if (!expense) return { kind: "not-found" as const };
      if (!expense.isCredit) return { kind: "not-credit" as const };
      const { remainingAmount } = calculateExpenseDebt(expense);
      if (paymentAmount > remainingAmount) return { kind: "too-much" as const, remainingAmount };

      const payment = await tx.expensePayment.create({
        data: {
          expenseId: expense.id,
          amount: paymentAmount,
          paidAt: data.paidAt ? new Date(data.paidAt) : new Date(),
          note: data.note?.trim() || null,
        },
      });
      return { kind: "created" as const, payment };
    }, { isolationLevel: "Serializable" });

    if (result.kind === "not-found") { res.status(404).json({ message: "Không tìm thấy khoản chi." }); return; }
    if (result.kind === "not-credit") { res.status(400).json({ message: "Chỉ khoản mua chịu mới nhận thanh toán." }); return; }
    if (result.kind === "too-much") { res.status(400).json({ message: `Số tiền trả vượt quá số nợ còn lại (${result.remainingAmount}).` }); return; }
    await recordAudit({ userId: req.user!.id, action: "CREATE", entityType: "ExpensePayment", entityId: result.payment.id, description: `Ghi nhận thanh toán ${result.payment.amount} cho khoản chi ${req.params.expenseId}.` });
    res.status(201).json(result.payment);
  } catch { res.status(400).json({ message: "Không thể ghi nhận thanh toán." }); }
});

// Xóa một lần thanh toán ghi nhầm của thành viên đang đăng nhập.
router.delete("/payments/:paymentId", async (req, res) => {
  try {
    const payment = await prisma.expensePayment.findFirst({
      where: { id: req.params.paymentId, expense: { cycle: { farm: { ownerId: req.user!.id } } } },
    });
    if (!payment) { res.status(404).json({ message: "Không tìm thấy lần thanh toán." }); return; }
    await prisma.expensePayment.delete({ where: { id: payment.id } });
    await recordAudit({ userId: req.user!.id, action: "DELETE", entityType: "ExpensePayment", entityId: payment.id, description: `Xóa lần thanh toán ${payment.amount} của khoản chi ${payment.expenseId}.` });
    res.status(204).send();
  } catch { res.status(500).json({ message: "Không thể xóa lần thanh toán." }); }
});

// Ghi nhận sản lượng loại A/B và giá bán thực tế.
router.post("/cycles/:cycleId/harvests", async (req, res) => {
  try {
    const data = req.body as {
      harvestedAt?: string;
      gradeAKg?: number;
      gradeBKg?: number;
      gradeAPrice?: number;
      gradeBPrice?: number;
      confirmQuarantineWarning?: unknown;
    };
    const cycle = await prisma.farmCycle.findFirst({ where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } } });
    if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
    if (data.gradeAKg === undefined || data.gradeBKg === undefined || data.gradeAPrice === undefined || data.gradeBPrice === undefined
      || !isNonNegativeNumber(data.gradeAKg) || !isNonNegativeNumber(data.gradeBKg)
      || !isNonNegativeNumber(data.gradeAPrice) || !isNonNegativeNumber(data.gradeBPrice)) {
      res.status(400).json({ message: "Sản lượng và giá bán phải là số không âm." });
      return;
    }
    if (data.harvestedAt !== undefined && !isValidDate(data.harvestedAt)) { res.status(400).json({ message: "Ngày thu hoạch không hợp lệ." }); return; }
    if (data.confirmQuarantineWarning !== undefined && typeof data.confirmQuarantineWarning !== "boolean") {
      res.status(400).json({ message: "Xác nhận cảnh báo cách ly không hợp lệ." });
      return;
    }
    const gradeAKg = data.gradeAKg;
    const gradeBKg = data.gradeBKg;
    const gradeAPrice = data.gradeAPrice;
    const gradeBPrice = data.gradeBPrice;
    const harvestedAt = data.harvestedAt ? new Date(data.harvestedAt) : new Date();
    const warnings = await getHarvestQuarantineWarnings(cycle.id, harvestedAt);
    if (warnings.length && data.confirmQuarantineWarning !== true) {
      res.status(409).json({
        code: "PRE_HARVEST_INTERVAL",
        message: "Ngày thu hoạch chưa đủ thời gian cách ly sau khi xịt thuốc.",
        warnings,
      });
      return;
    }
    const harvest = await prisma.$transaction(async (tx) => {
      const created = await tx.harvest.create({
        data: {
          cycleId: cycle.id,
          harvestedAt,
          gradeAKg,
          gradeBKg,
          gradeAPrice,
          gradeBPrice,
        },
      });
      await syncActualHarvestDate(tx, cycle.id);
      return created;
    });
    await recordAudit({ userId: req.user!.id, action: "CREATE", entityType: "Harvest", entityId: harvest.id, description: `Ghi nhận thu hoạch loại A ${harvest.gradeAKg} kg và loại B ${harvest.gradeBKg} kg.` });
    res.status(201).json(harvest);
  } catch { res.status(400).json({ message: "Không thể ghi nhận thu hoạch." }); }
});

// Danh sách lần thu hoạch của một đợt canh tác.
router.get("/cycles/:cycleId/harvests", async (req, res) => {
  const cycle = await getCycleForUser(req.params.cycleId, req.user!.id);
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  const harvests = await prisma.harvest.findMany({ where: { cycleId: cycle.id }, orderBy: { harvestedAt: "asc" } });
  res.json(harvests);
});

// Cập nhật thông tin một lần thu hoạch.
router.patch("/cycles/:cycleId/harvests/:harvestId", async (req, res) => {
  try {
    const harvest = await prisma.harvest.findFirst({
      where: { id: req.params.harvestId, cycleId: req.params.cycleId, cycle: { farm: { ownerId: req.user!.id } } },
    });
    if (!harvest) { res.status(404).json({ message: "Không tìm thấy thu hoạch." }); return; }
    const data = req.body as {
      harvestedAt?: string;
      gradeAKg?: number;
      gradeBKg?: number;
      gradeAPrice?: number;
      gradeBPrice?: number;
      confirmQuarantineWarning?: unknown;
    };
    if (data.harvestedAt !== undefined && !isValidDate(data.harvestedAt)) { res.status(400).json({ message: "Ngày thu hoạch không hợp lệ." }); return; }
    for (const value of [data.gradeAKg, data.gradeBKg, data.gradeAPrice, data.gradeBPrice]) {
      if (value !== undefined && !isNonNegativeNumber(value)) { res.status(400).json({ message: "Sản lượng và giá bán phải là số không âm." }); return; }
    }
    if (data.confirmQuarantineWarning !== undefined && typeof data.confirmQuarantineWarning !== "boolean") {
      res.status(400).json({ message: "Xác nhận cảnh báo cách ly không hợp lệ." });
      return;
    }
    const harvestedAt = data.harvestedAt !== undefined ? new Date(data.harvestedAt) : harvest.harvestedAt;
    const warnings = await getHarvestQuarantineWarnings(harvest.cycleId, harvestedAt);
    if (warnings.length && data.confirmQuarantineWarning !== true) {
      res.status(409).json({
        code: "PRE_HARVEST_INTERVAL",
        message: "Ngày thu hoạch chưa đủ thời gian cách ly sau khi xịt thuốc.",
        warnings,
      });
      return;
    }
    const updated = await prisma.$transaction(async (tx) => {
      const updatedHarvest = await tx.harvest.update({
        where: { id: harvest.id },
        data: {
          ...(data.harvestedAt !== undefined ? { harvestedAt: new Date(data.harvestedAt) } : {}),
          ...(data.gradeAKg !== undefined ? { gradeAKg: data.gradeAKg } : {}),
          ...(data.gradeBKg !== undefined ? { gradeBKg: data.gradeBKg } : {}),
          ...(data.gradeAPrice !== undefined ? { gradeAPrice: data.gradeAPrice } : {}),
          ...(data.gradeBPrice !== undefined ? { gradeBPrice: data.gradeBPrice } : {}),
        },
      });
      await syncActualHarvestDate(tx, harvest.cycleId);
      return updatedHarvest;
    });
    await recordAudit({ userId: req.user!.id, action: "UPDATE", entityType: "Harvest", entityId: updated.id, description: `Cập nhật thu hoạch ngày ${updated.harvestedAt.toISOString().slice(0, 10)}.` });
    res.json(updated);
  } catch { res.status(400).json({ message: "Không thể cập nhật thu hoạch." }); }
});

// Xóa một lần thu hoạch.
router.delete("/cycles/:cycleId/harvests/:harvestId", async (req, res) => {
  const harvest = await prisma.$transaction(async (tx) => {
    const existing = await tx.harvest.findFirst({
      where: { id: req.params.harvestId, cycleId: req.params.cycleId, cycle: { farm: { ownerId: req.user!.id } } },
    });
    if (!existing) return null;
    await tx.harvest.delete({ where: { id: existing.id } });
    await syncActualHarvestDate(tx, existing.cycleId);
    return existing;
  });
  if (!harvest) { res.status(404).json({ message: "Không tìm thấy thu hoạch." }); return; }
  await recordAudit({ userId: req.user!.id, action: "DELETE", entityType: "Harvest", entityId: harvest.id, description: `Xóa thu hoạch ngày ${harvest.harvestedAt.toISOString().slice(0, 10)}.` });
  res.status(204).send();
});

// Tính tổng vốn, hòa vốn và lợi nhuận của một đợt canh tác.
router.get("/cycles/:cycleId/summary", async (req, res) => {
  const cycle = await prisma.farmCycle.findFirst({
    where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } },
    include: { nights: true, expenses: { include: { payments: true } }, harvests: true },
  });
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  const electricityCost = cycle.cycleType === "NGHICH_VU"
    ? calculateElectricityCost(cycle.nights, cycle.vatPercent)
    : 0;
  const expenses = cycle.expenses.map((expense) => {
    const { payments, ...expenseData } = expense;
    return { ...expenseData, ...calculateExpenseDebt(expense) };
  });
  const financials = calculateCycleFinancialSummary(
    electricityCost,
    cycle.expenses,
    cycle.harvests,
    cycle.estimatedYieldKg,
  );
  const [lastFertilizer, lastSpraying] = await Promise.all([
    prisma.farmActivity.findFirst({
      where: { cycleId: cycle.id, type: "FERTILIZER", deletedAt: null },
      select: { doneAt: true },
      orderBy: { doneAt: "desc" },
    }),
    prisma.farmActivity.findFirst({
      where: { cycleId: cycle.id, type: "SPRAYING", deletedAt: null },
      select: { doneAt: true },
      orderBy: { doneAt: "desc" },
    }),
  ]);
  res.json({
    cycle: { ...cycle, expenses, timelineWarnings: getCycleTimelineWarnings(cycle) },
    latestCare: {
      fertilizer: lastFertilizer?.doneAt ?? null,
      spraying: lastSpraying?.doneAt ?? null,
    },
    electricityCost,
    ...financials,
  });
});

// Tạo báo cáo Excel đầy đủ cho đợt thuộc tài khoản đang đăng nhập.
router.get("/cycles/:cycleId/report.xlsx", async (req, res) => {
  await exportCycleReport(req.params.cycleId, req.user!.id, "xlsx", res);
});

// Tạo báo cáo PDF có font Unicode cho đợt thuộc tài khoản đang đăng nhập.
router.get("/cycles/:cycleId/report.pdf", async (req, res) => {
  await exportCycleReport(req.params.cycleId, req.user!.id, "pdf", res);
});

// Tổng hợp chi phí và tiền điện theo nhóm hoặc tháng của một đợt.
router.get("/cycles/:cycleId/expense-summary", async (req, res) => {
  const groupBy = parseExpenseSummaryGroupBy(req.query.groupBy);
  if (!groupBy) { res.status(400).json({ message: "Chỉ hỗ trợ nhóm theo danh mục, tháng hoặc giai đoạn." }); return; }
  const cycle = await prisma.farmCycle.findFirst({
    where: { id: req.params.cycleId, farm: { ownerId: req.user!.id } },
    include: {
      expenses: { include: { payments: true } },
      nights: true,
      activities: { where: { deletedAt: null }, select: { expenseId: true, stage: true } },
    },
  });
  if (!cycle) { res.status(404).json({ message: "Không tìm thấy đợt canh tác." }); return; }
  res.json(buildExpenseSummary([cycle], groupBy));
});

// Tổng hợp chi phí và tiền điện theo nhóm hoặc tháng của toàn bộ vườn.
router.get("/:farmId/expense-summary", async (req, res) => {
  const groupBy = parseExpenseSummaryGroupBy(req.query.groupBy);
  if (!groupBy) { res.status(400).json({ message: "Chỉ hỗ trợ nhóm theo danh mục, tháng hoặc giai đoạn." }); return; }
  const farm = await prisma.farm.findFirst({
    where: { id: req.params.farmId, ownerId: req.user!.id },
    include: {
      cycles: {
        include: {
          expenses: { include: { payments: true } },
          nights: true,
          activities: { where: { deletedAt: null }, select: { expenseId: true, stage: true } },
        },
      },
    },
  });
  if (!farm) { res.status(404).json({ message: "Không tìm thấy vườn." }); return; }
  res.json(buildExpenseSummary(farm.cycles, groupBy));
});

export default router;
