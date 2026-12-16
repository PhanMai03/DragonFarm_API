import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import type { Server } from "node:http";
import express from "express";
import ExcelJS from "exceljs";
import type { Router } from "express";

let prisma: typeof import("../db").prisma;
let createToken: typeof import("../auth").createToken;
let appServer: Server;
let baseUrl = "";
const restorers: Array<() => void> = [];

function stub(target: object, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restorers.push(() => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  });
}

function stubAuthenticatedUser() {
  stub(prisma.user, "findUnique", async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    email: null,
    phone: null,
    name: "Người kiểm thử",
    role: "MEMBER",
    tokenVersion: 0,
  }));
}

async function sendRequest(path: string, method: string, userId: string, body?: unknown) {
  const token = createToken({ id: userId, email: null, phone: null, name: "Người kiểm thử", role: "MEMBER" });
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function reportFixture(includeData: boolean) {
  return {
    id: "cycle-1",
    name: "Đợt mùa thuận",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    endedAt: null,
    cycleType: "THUAN_VU" as const,
    lightingStartDate: null,
    budDate: null,
    bloomDate: null,
    expectedHarvestDate: null,
    actualHarvestDate: null,
    status: "ACTIVE",
    estimatedYieldKg: 10,
    vatPercent: 10,
    farm: { name: "Vườn nhà mình" },
    nights: includeData ? [{
      nightDate: new Date("2026-01-02T00:00:00.000Z"),
      status: "ACTIVE" as const,
      kwhConsumed: 1,
      appliedPricePerKwh: 100,
    }] : [],
    expenses: includeData ? [{
      id: "expense-1",
      category: "FERTILIZER" as const,
      amount: 1000,
      occurredAt: new Date("2026-01-03T00:00:00.000Z"),
      description: "Phân gà hoai mục",
      isCredit: true,
      supplierName: "Đại lý Hai Lúa",
      dueDate: new Date("2026-02-01T00:00:00.000Z"),
      payments: [{
        id: "payment-1",
        amount: 400,
        paidAt: new Date("2026-01-04T00:00:00.000Z"),
        note: "Trả lần đầu",
      }],
    }] : [],
    harvests: includeData ? [{
      harvestedAt: new Date("2026-01-05T00:00:00.000Z"),
      gradeAKg: 5,
      gradeBKg: 2,
      gradeAPrice: 2000,
      gradeBPrice: 1000,
    }] : [],
    activities: includeData ? [{
      doneAt: new Date("2026-01-06T00:00:00.000Z"),
      type: "FERTILIZER" as const,
      productName: "Phân gà hoai mục",
      quantity: 1,
      unit: "bao",
      target: null,
      preHarvestDays: null,
      note: "Bón quanh gốc",
      expense: { amount: 1000, description: "Phân gà hoai mục", supplierName: "Đại lý Hai Lúa" },
    }] : [],
  };
}

before(async () => {
  process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:5432/dragonfarm_test";
  process.env.JWT_SECRET = "test-secret-for-route-tests-only";
  const [{ prisma: prismaClient }, { createToken: createJwt }, farmModule] = await Promise.all([
    import("../db.js"),
    import("../auth.js"),
    import("./farm.js"),
  ]);
  const farmRouter = farmModule.default as unknown as Router;
  prisma = prismaClient;
  createToken = createJwt;

  const app = express();
  app.use(express.json());
  app.use("/api/farms", farmRouter);
  appServer = app.listen(0);
  await new Promise<void>((resolve) => appServer.once("listening", resolve));
  const address = appServer.address();
  if (!address || typeof address === "string") throw new Error("Không lấy được cổng kiểm thử.");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore();
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    appServer.close((error) => error ? reject(error) : resolve());
  });
  await prisma.$disconnect();
});

test("cho phép chủ vườn cập nhật dữ liệu hợp lệ", async () => {
  stubAuthenticatedUser();
  stub(prisma.farm, "findFirst", async ({ where }: { where: { ownerId: string } }) =>
    where.ownerId === "owner-1" ? { id: "farm-1", ownerId: "owner-1", name: "Vườn cũ" } : null);
  stub(prisma.farm, "update", async ({ data }: { data: { name: string; areaM2: number } }) => ({
    id: "farm-1",
    name: data.name,
    areaM2: data.areaM2,
    description: null,
  }));
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/farms/farm-1", "PATCH", "owner-1", { name: "Vườn mới", areaM2: 12 });
  const result = await response.json() as { name: string; areaM2: number };

  assert.equal(response.status, 200);
  assert.equal(result.name, "Vườn mới");
  assert.equal(result.areaM2, 12);
});

test("không cho cập nhật vườn của tài khoản khác", async () => {
  stubAuthenticatedUser();
  let updateCalled = false;
  stub(prisma.farm, "findFirst", async () => null);
  stub(prisma.farm, "update", async () => {
    updateCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms/farm-1", "PATCH", "another-user", { name: "Không được sửa" });

  assert.equal(response.status, 404);
  assert.equal(updateCalled, false);
});

test("từ chối dữ liệu cập nhật không hợp lệ", async () => {
  stubAuthenticatedUser();
  stub(prisma.farm, "findFirst", async () => ({ id: "farm-1", ownerId: "owner-1", name: "Vườn" }));
  let updateCalled = false;
  stub(prisma.farm, "update", async () => {
    updateCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms/farm-1", "PATCH", "owner-1", { areaM2: -1 });
  const result = await response.json() as { message: string };

  assert.equal(response.status, 400);
  assert.match(result.message, /không âm/);
  assert.equal(updateCalled, false);
});

test("từ chối diện tích vườn sai kiểu khi tạo", async () => {
  stubAuthenticatedUser();
  let createCalled = false;
  stub(prisma.farm, "create", async () => {
    createCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms", "POST", "owner-1", {
    name: "Vườn nhà",
    areaM2: "không phải số",
  });

  assert.equal(response.status, 400);
  assert.equal(createCalled, false);
});

test("tạo vụ trái mùa không cần thông số chong đèn và cảnh báo mốc ngày không hợp lý", async () => {
  stubAuthenticatedUser();
  stub(prisma.farm, "findFirst", async () => ({ id: "farm-1", ownerId: "owner-1" }));
  let createdData: Record<string, unknown> | null = null;
  stub(prisma.farmCycle, "create", async ({ data }: { data: Record<string, unknown> }) => {
    createdData = data;
    return { id: "cycle-1", ...data, status: "ACTIVE", endedAt: null };
  });
  stub(prisma.auditLog, "create", async () => ({}));

  const invalidLightingResponse = await sendRequest("/api/farms/farm-1/cycles", "POST", "owner-1", {
    name: "Vụ chong đèn",
    cycleType: "NGHICH_VU",
    estimatedYieldKg: 20,
  });
  assert.equal(invalidLightingResponse.status, 400);
  assert.equal(createdData, null);

  const response = await sendRequest("/api/farms/farm-1/cycles", "POST", "owner-1", {
    name: "Vụ trái mùa",
    cycleType: "THUAN_VU",
    estimatedYieldKg: 20,
    bloomDate: "2026-12-10",
    expectedHarvestDate: "2026-12-05",
  });
  const result = await response.json() as { cycleType: string; bulbCount: number | null; timelineWarnings: string[] };

  assert.equal(response.status, 201);
  assert.equal(result.cycleType, "THUAN_VU");
  assert.equal(result.bulbCount, null);
  assert.equal(result.timelineWarnings.length, 1);
});

test("chặn đổi sang vụ trái mùa khi đợt đã có đêm chong đèn", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    cycleType: "NGHICH_VU",
    startedAt: new Date("2026-01-01T00:00:00Z"),
    endedAt: null,
    status: "ACTIVE",
    bulbCount: 10,
    bulbWattage: 100,
    hoursPerNight: 8,
    appliedPricePerKwh: 3000,
    vatPercent: 10,
    estimatedYieldKg: 100,
    lightingStartDate: null,
    budDate: null,
    bloomDate: null,
    expectedHarvestDate: null,
    actualHarvestDate: null,
  }));
  stub(prisma.electricityNight, "count", async () => 1);
  let updateCalled = false;
  stub(prisma.farmCycle, "update", async () => {
    updateCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1", "PATCH", "owner-1", { cycleType: "THUAN_VU" });
  const result = await response.json() as { message: string };

  assert.equal(response.status, 409);
  assert.match(result.message, /đã có đêm chong đèn/);
  assert.equal(updateCalled, false);
});

test("chặn đổi sang vụ trái mùa khi còn hoạt động ở giai đoạn chong đèn", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    cycleType: "NGHICH_VU",
    startedAt: new Date("2026-01-01T00:00:00Z"),
    endedAt: null,
    status: "ACTIVE",
    bulbCount: 10,
    bulbWattage: 100,
    hoursPerNight: 8,
    appliedPricePerKwh: 3000,
    vatPercent: 10,
    estimatedYieldKg: 100,
    lightingStartDate: null,
    budDate: null,
    bloomDate: null,
    expectedHarvestDate: null,
    actualHarvestDate: null,
  }));
  stub(prisma.electricityNight, "count", async () => 0);
  stub(prisma.farmActivity, "count", async () => 1);
  let updateCalled = false;
  stub(prisma.farmCycle, "update", async () => {
    updateCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1", "PATCH", "owner-1", { cycleType: "THUAN_VU" });
  const result = await response.json() as { message: string };

  assert.equal(response.status, 409);
  assert.match(result.message, /giai đoạn chong đèn/);
  assert.equal(updateCalled, false);
});

test("API không cho ghi đêm chong đèn vào vụ trái mùa", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    cycleType: "THUAN_VU",
    bulbCount: null,
    bulbWattage: null,
    hoursPerNight: null,
  }));
  let createCalled = false;
  stub(prisma.electricityNight, "create", async () => {
    createCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/nights", "POST", "owner-1", {
    nightDate: "2026-12-16",
  });
  const result = await response.json() as { message: string };

  assert.equal(response.status, 400);
  assert.match(result.message, /Vụ trái mùa không ghi đêm chong đèn/);
  assert.equal(createCalled, false);
});

test("cho phép ghi đêm chong đèn vào ngày tương lai và từ chối ngày không hợp lệ", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    bulbCount: 10,
    bulbWattage: 100,
    hoursPerNight: 8,
    appliedPricePerKwh: 3000,
  }));
  let createCalled = false;
  stub(prisma.electricityNight, "create", async ({ data }: { data: { nightDate: Date } }) => {
    createCalled = true;
    return { id: "night-1", ...data };
  });
  stub(prisma.auditLog, "create", async () => ({}));

  const futureResponse = await sendRequest("/api/farms/cycles/cycle-1/nights", "POST", "owner-1", {
    nightDate: "2026-12-20",
    status: "ACTIVE",
  });
  assert.equal(futureResponse.status, 201);
  assert.equal(createCalled, true);

  createCalled = false;
  const invalidDateResponse = await sendRequest("/api/farms/cycles/cycle-1/nights", "POST", "owner-1", {
    nightDate: "2026-02-30",
    status: "ACTIVE",
  });
  assert.equal(invalidDateResponse.status, 400);
  assert.equal(createCalled, false);
});

test("tổng hợp chi phí theo nhóm gồm tiền điện đúng một lần và công nợ", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async ({ where }: { where: { farm: { ownerId: string } } }) => {
    assert.equal(where.farm.ownerId, "owner-1");
    return {
      cycleType: "NGHICH_VU",
      vatPercent: 10,
      expenses: [
        { id: "expense-1", category: "FERTILIZER", amount: 100000, occurredAt: new Date("2026-12-10T00:00:00Z"), isCredit: false, payments: [] },
        { id: "expense-2", category: "PESTICIDE", amount: 200000, occurredAt: new Date("2026-12-11T00:00:00Z"), isCredit: true, payments: [{ amount: 50000 }] },
      ],
      nights: [
        { status: "ACTIVE", nightDate: new Date("2026-12-12T00:00:00Z"), kwhConsumed: 10, appliedPricePerKwh: 3000 },
        { status: "CANCELLED", nightDate: new Date("2026-12-13T00:00:00Z"), kwhConsumed: 10, appliedPricePerKwh: 3000 },
      ],
    };
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/expense-summary?groupBy=category", "GET", "owner-1");
  const result = await response.json() as {
    total: number;
    groups: { key: string; amount: number; percent: number; count: number; paidAmount: number; debtAmount: number }[];
  };
  const electricity = result.groups.find((group) => group.key === "ELECTRICITY");
  const pesticide = result.groups.find((group) => group.key === "PESTICIDE");

  assert.equal(response.status, 200);
  assert.equal(result.total, 333000);
  assert.equal(result.groups.reduce((total, group) => total + group.amount, 0), result.total);
  assert.deepEqual(electricity && { amount: electricity.amount, count: electricity.count, debtAmount: electricity.debtAmount }, {
    amount: 33000,
    count: 1,
    debtAmount: 0,
  });
  assert.deepEqual(pesticide && { paidAmount: pesticide.paidAmount, debtAmount: pesticide.debtAmount }, {
    paidAmount: 50000,
    debtAmount: 150000,
  });
});

test("tổng hợp chi phí theo giai đoạn gộp chi phí chưa gắn hoạt động và tiền điện", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async ({ include }: { include: { activities: { where: { deletedAt: null } } } }) => {
    assert.deepEqual(include.activities.where, { deletedAt: null });
    return {
      cycleType: "NGHICH_VU",
      vatPercent: 0,
      expenses: [
        { id: "expense-1", category: "FERTILIZER", amount: 100, occurredAt: new Date("2026-12-10T00:00:00Z"), isCredit: false, payments: [] },
        { id: "expense-2", category: "LABOR", amount: 200, occurredAt: new Date("2026-12-11T00:00:00Z"), isCredit: true, payments: [{ amount: 50 }] },
        { id: "expense-3", category: "PESTICIDE", amount: 300, occurredAt: new Date("2026-12-12T00:00:00Z"), isCredit: false, payments: [] },
      ],
      activities: [
        { expenseId: "expense-1", stage: "RECOVERY" },
        { expenseId: "expense-2", stage: null },
      ],
      nights: [
        { status: "ACTIVE", nightDate: new Date("2026-12-12T00:00:00Z"), kwhConsumed: 1, appliedPricePerKwh: 100 },
        { status: "CANCELLED", nightDate: new Date("2026-12-13T00:00:00Z"), kwhConsumed: 10, appliedPricePerKwh: 100 },
      ],
    };
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/expense-summary?groupBy=stage", "GET", "owner-1");
  const result = await response.json() as { total: number; groups: { key: string; label: string; amount: number; debtAmount: number }[] };

  assert.equal(response.status, 200);
  assert.equal(result.total, 700);
  assert.equal(result.groups.reduce((total, group) => total + group.amount, 0), result.total);
  assert.deepEqual(result.groups.map(({ key, label, amount, debtAmount }) => ({ key, label, amount, debtAmount })), [
    { key: "UNASSIGNED", label: "Chưa phân giai đoạn", amount: 600, debtAmount: 150 },
    { key: "RECOVERY", label: "Phục hồi", amount: 100, debtAmount: 0 },
  ]);
});

test("summary vụ trái mùa không tính điện và trả lãi sổ sách, tiền mặt cùng dư nợ", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    cycleType: "THUAN_VU",
    startedAt: new Date("2026-01-01T00:00:00Z"),
    endedAt: null,
    status: "ACTIVE",
    bulbCount: null,
    bulbWattage: null,
    hoursPerNight: null,
    appliedPricePerKwh: 0,
    vatPercent: 0,
    estimatedYieldKg: 1,
    lightingStartDate: null,
    budDate: null,
    bloomDate: null,
    expectedHarvestDate: null,
    actualHarvestDate: null,
    nights: [{ status: "ACTIVE", kwhConsumed: 10, appliedPricePerKwh: 3000 }],
    expenses: [{
      category: "FERTILIZER",
      amount: 1000,
      isCredit: true,
      payments: [{ amount: 200 }],
    }],
    harvests: [{ gradeAKg: 1, gradeBKg: 0, gradeAPrice: 2000, gradeBPrice: 0 }],
  }));
  stub(prisma.farmActivity, "findFirst", async () => null);

  const response = await sendRequest("/api/farms/cycles/cycle-1/summary", "GET", "owner-1");
  const result = await response.json() as {
    electricityCost: number;
    bookProfit: number;
    cashProfit: number;
    totalDebt: number;
  };

  assert.equal(response.status, 200);
  assert.equal(result.electricityCost, 0);
  assert.equal(result.bookProfit, 1000);
  assert.equal(result.cashProfit, 1800);
  assert.equal(result.totalDebt, 800);
  assert.equal(result.cashProfit - result.bookProfit, result.totalDebt);
});

test("chi phí vụ trái mùa không tự thêm tiền điện", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    cycleType: "THUAN_VU",
    vatPercent: 10,
    expenses: [],
    nights: [{ status: "ACTIVE", nightDate: new Date("2026-12-16T00:00:00Z"), kwhConsumed: 10, appliedPricePerKwh: 3000 }],
  }));

  const response = await sendRequest("/api/farms/cycles/cycle-1/expense-summary?groupBy=category", "GET", "owner-1");
  const result = await response.json() as { total: number; groups: { key: string }[] };

  assert.equal(response.status, 200);
  assert.equal(result.total, 0);
  assert.deepEqual(result.groups, []);
});

test("tổng hợp toàn vườn theo tháng cộng nhiều đợt và chỉ tính đêm ACTIVE", async () => {
  stubAuthenticatedUser();
  stub(prisma.farm, "findFirst", async ({ where }: { where: { ownerId: string } }) => {
    assert.equal(where.ownerId, "owner-1");
    return {
      cycles: [
        {
          cycleType: "NGHICH_VU",
          vatPercent: 0,
          expenses: [{ category: "FERTILIZER", amount: 10, occurredAt: new Date("2026-12-10T00:00:00Z"), isCredit: false, payments: [] }],
          nights: [{ status: "ACTIVE", nightDate: new Date("2026-12-12T00:00:00Z"), kwhConsumed: 1, appliedPricePerKwh: 100 }],
        },
        {
          cycleType: "NGHICH_VU",
          vatPercent: 10,
          expenses: [{ category: "PESTICIDE", amount: 20, occurredAt: new Date("2026-12-11T00:00:00Z"), isCredit: true, payments: [{ amount: 5 }] }],
          nights: [
            { status: "ACTIVE", nightDate: new Date("2026-12-13T00:00:00Z"), kwhConsumed: 2, appliedPricePerKwh: 100 },
            { status: "CANCELLED", nightDate: new Date("2026-12-14T00:00:00Z"), kwhConsumed: 2, appliedPricePerKwh: 100 },
          ],
        },
      ],
    };
  });

  const response = await sendRequest("/api/farms/farm-1/expense-summary?groupBy=month", "GET", "owner-1");
  const result = await response.json() as { total: number; groups: { key: string; amount: number; count: number; paidAmount: number; debtAmount: number }[] };

  assert.equal(response.status, 200);
  assert.equal(result.total, 350);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(result.groups[0], {
    key: "2026-12",
    label: "12/2026",
    amount: 350,
    paidAmount: 335,
    debtAmount: 15,
    count: 4,
    percent: 100,
  });
});

test("chặn xóa đợt còn dữ liệu con và trả về số lượng", async () => {
  stubAuthenticatedUser();
  let deleteCalled = false;
  const tx = {
    farmCycle: {
      findFirst: async ({ where }: { where: { farm: { ownerId: string } } }) => {
        assert.equal(where.farm.ownerId, "owner-1");
        return { id: "cycle-1", name: "Đợt 1", _count: { nights: 1, expenses: 2, harvests: 0, activities: 1 } };
      },
      delete: async () => {
        deleteCalled = true;
        return {};
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));

  const response = await sendRequest("/api/farms/cycles/cycle-1", "DELETE", "owner-1");
  const result = await response.json() as { counts: { cycles: number; nights: number; expenses: number; harvests: number; activities: number } };

  assert.equal(response.status, 409);
  assert.deepEqual(result.counts, { cycles: 0, nights: 1, expenses: 2, harvests: 0, activities: 1 });
  assert.equal(deleteCalled, false);
});

test("chặn xóa vườn còn đợt canh tác và trả tổng số dữ liệu liên quan", async () => {
  stubAuthenticatedUser();
  let deleteCalled = false;
  const tx = {
    farm: {
      findFirst: async () => ({
        id: "farm-1",
        name: "Vườn 1",
        cycles: [
          { _count: { nights: 1, expenses: 2, harvests: 0, activities: 2 } },
          { _count: { nights: 3, expenses: 0, harvests: 1, activities: 0 } },
        ],
      }),
      delete: async () => {
        deleteCalled = true;
        return {};
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));

  const response = await sendRequest("/api/farms/farm-1", "DELETE", "owner-1");
  const result = await response.json() as { counts: { cycles: number; nights: number; expenses: number; harvests: number; activities: number } };

  assert.equal(response.status, 409);
  assert.deepEqual(result.counts, { cycles: 2, nights: 4, expenses: 2, harvests: 1, activities: 2 });
  assert.equal(deleteCalled, false);
});

test("không xóa đợt không thuộc tài khoản đang đăng nhập", async () => {
  stubAuthenticatedUser();
  let deleteCalled = false;
  const tx = {
    farmCycle: {
      findFirst: async ({ where }: { where: { farm: { ownerId: string } } }) => {
        assert.equal(where.farm.ownerId, "another-user");
        return null;
      },
      delete: async () => {
        deleteCalled = true;
        return {};
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));

  const response = await sendRequest("/api/farms/cycles/cycle-1", "DELETE", "another-user");

  assert.equal(response.status, 404);
  assert.equal(deleteCalled, false);
});

test("cho phép xóa đợt của chủ khi không còn dữ liệu con", async () => {
  stubAuthenticatedUser();
  let deleteCalled = false;
  const tx = {
    farmCycle: {
      findFirst: async () => ({ id: "cycle-1", name: "Đợt 1", _count: { nights: 0, expenses: 0, harvests: 0, activities: 0 } }),
      delete: async () => {
        deleteCalled = true;
        return {};
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/farms/cycles/cycle-1", "DELETE", "owner-1");

  assert.equal(response.status, 204);
  assert.equal(deleteCalled, true);
});

test("trả nhiều lần không vượt quá số nợ còn lại", async () => {
  stubAuthenticatedUser();
  let createCalled = false;
  const tx = {
    expense: {
      findFirst: async () => ({
        id: "expense-1",
        cycleId: "cycle-1",
        amount: 500000,
        isCredit: true,
        payments: [{ amount: 200000 }],
      }),
    },
    expensePayment: {
      create: async ({ data }: { data: { amount: number } }) => {
        createCalled = true;
        return { id: "payment-1", expenseId: "expense-1", ...data };
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));
  stub(prisma.auditLog, "create", async () => ({}));

  const firstResponse = await sendRequest("/api/farms/cycles/cycle-1/expenses/expense-1/payments", "POST", "owner-1", { amount: 100000, paidAt: "2026-12-16" });
  assert.equal(firstResponse.status, 201);
  assert.equal(createCalled, true);

  createCalled = false;
  const secondResponse = await sendRequest("/api/farms/cycles/cycle-1/expenses/expense-1/payments", "POST", "owner-1", { amount: 400000, paidAt: "2026-12-16" });
  assert.equal(secondResponse.status, 400);
  assert.equal(createCalled, false);
});

test("chặn sửa amount mua chịu thấp hơn tổng đã trả", async () => {
  stubAuthenticatedUser();
  let updateCalled = false;
  const tx = {
    expense: {
      findFirst: async () => ({
        id: "expense-1",
        cycleId: "cycle-1",
        amount: 500000,
        isCredit: true,
        category: "FERTILIZER",
        payments: [{ amount: 300000 }],
      }),
      update: async () => {
        updateCalled = true;
        return {};
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));

  const response = await sendRequest("/api/farms/cycles/cycle-1/expenses/expense-1", "PATCH", "owner-1", { amount: 200000 });

  assert.equal(response.status, 400);
  assert.equal(updateCalled, false);
});

test("chỉ chủ sở hữu mới xóa được lần thanh toán", async () => {
  stubAuthenticatedUser();
  let deleteCalled = false;
  stub(prisma.expensePayment, "findFirst", async () => null);
  stub(prisma.expensePayment, "delete", async () => {
    deleteCalled = true;
    return {};
  });

  const response = await sendRequest("/api/farms/payments/payment-1", "DELETE", "another-user");

  assert.equal(response.status, 404);
  assert.equal(deleteCalled, false);
});

test("không cho xem nhật ký của đợt thuộc tài khoản khác", async () => {
  stubAuthenticatedUser();
  let listCalled = false;
  stub(prisma.farmCycle, "findFirst", async () => null);
  stub(prisma.farmActivity, "findMany", async () => {
    listCalled = true;
    return [];
  });

  const response = await sendRequest("/api/farms/cycles/other-cycle/activities", "GET", "owner-1");

  assert.equal(response.status, 404);
  assert.equal(listCalled, false);
});

test("lọc hoạt động chưa phân giai đoạn theo quyền sở hữu đợt", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({ id: "cycle-1", cycleType: "NGHICH_VU" }));
  let activityWhere: { cycleId: string; stage: null; deletedAt: null } | null = null;
  stub(prisma.farmActivity, "findMany", async ({ where }: { where: { cycleId: string; stage: null; deletedAt: null } }) => {
    activityWhere = where;
    return [];
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/activities?stage=UNASSIGNED", "GET", "owner-1");

  assert.equal(response.status, 200);
  assert.deepEqual(activityWhere, { cycleId: "cycle-1", deletedAt: null, stage: null });
});

test("cập nhật được giai đoạn của hoạt động thuộc đợt chong đèn", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmActivity, "findFirst", async () => ({
    id: "activity-1",
    type: "WATERING",
    cycle: { cycleType: "NGHICH_VU" },
  }));
  let updatedStage: string | null | undefined;
  stub(prisma.farmActivity, "update", async ({ data }: { data: { stage?: string | null } }) => {
    updatedStage = data.stage;
    return {
      id: "activity-1",
      type: "WATERING",
      doneAt: new Date("2026-12-16T00:00:00Z"),
      expense: null,
      ...data,
    };
  });
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/farms/activities/activity-1", "PATCH", "owner-1", { stage: "LIGHTING" });

  assert.equal(response.status, 200);
  assert.equal(updatedStage, "LIGHTING");
});

test("đợt trái mùa không nhận hoạt động thuộc giai đoạn chong đèn", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    cycleType: "THUAN_VU",
    lightingStartDate: null,
    bloomDate: null,
  }));
  let transactionInvoked = false;
  stub(prisma, "$transaction", async () => {
    transactionInvoked = true;
    return {};
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/activities", "POST", "owner-1", {
    type: "WATERING",
    doneAt: "2026-12-16",
    stage: "LIGHTING",
  });
  const result = await response.json() as { message: string };

  assert.equal(response.status, 400);
  assert.match(result.message, /Đợt trái mùa/);
  assert.equal(transactionInvoked, false);
});

test("tạo việc bón phân và chi phí trong cùng transaction", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({
    id: "cycle-1",
    farmId: "farm-1",
    cycleType: "NGHICH_VU",
    lightingStartDate: new Date("2026-12-01T00:00:00Z"),
    bloomDate: new Date("2026-12-15T00:00:00Z"),
  }));
  let transactionInvoked = false;
  let createdExpense = false;
  let createdActivity = false;
  const tx = {
    expense: {
      create: async ({ data }: { data: { cycleId: string; category: string; amount: number } }) => {
        assert.equal(data.cycleId, "cycle-1");
        assert.equal(data.category, "FERTILIZER");
        assert.equal(data.amount, 250000);
        createdExpense = true;
        return { id: "expense-1", ...data, isCredit: false, supplierName: null, dueDate: null, description: "Phân gà" };
      },
    },
    farmActivity: {
      create: async ({ data }: { data: { type: string; expenseId: string | null; stage: string | null } }) => {
        assert.equal(data.type, "FERTILIZER");
        assert.equal(data.expenseId, "expense-1");
        assert.equal(data.stage, "FRUIT_GROWING");
        createdActivity = true;
        return { id: "activity-1", ...data, doneAt: new Date("2026-12-16T12:00:00Z"), expense: { id: "expense-1", amount: 250000, isCredit: false, supplierName: null, dueDate: null, description: "Phân gà" } };
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => {
    transactionInvoked = true;
    return operation(tx);
  });
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/farms/cycles/cycle-1/activities", "POST", "owner-1", {
    type: "FERTILIZER",
    doneAt: "2026-12-16",
    productName: "Phân gà",
    expense: { amount: 250000, isCredit: false },
  });

  assert.equal(response.status, 201);
  assert.equal(transactionInvoked, true);
  assert.equal(createdExpense, true);
  assert.equal(createdActivity, true);
});

test("xóa mềm hoạt động và chỉ xóa chi phí khi được yêu cầu rõ ràng", async () => {
  stubAuthenticatedUser();
  let expenseDeleteCount = 0;
  const updates: { deletedAt: Date; expenseId?: null }[] = [];
  const tx = {
    farmActivity: {
      findFirst: async () => ({
        id: "activity-1",
        type: "FERTILIZER",
        doneAt: new Date("2026-12-16T12:00:00Z"),
        expenseId: "expense-1",
        expense: { id: "expense-1", payments: [] },
      }),
      update: async ({ data }: { data: { deletedAt: Date; expenseId?: null } }) => {
        updates.push(data);
        return {};
      },
    },
    expense: {
      delete: async () => {
        expenseDeleteCount += 1;
        return {};
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx));
  stub(prisma.auditLog, "create", async () => ({}));

  const keepExpense = await sendRequest("/api/farms/activities/activity-1", "DELETE", "owner-1", {});
  assert.equal(keepExpense.status, 200);
  assert.equal(expenseDeleteCount, 0);
  assert.equal(updates[0].expenseId, undefined);

  const deleteExpense = await sendRequest("/api/farms/activities/activity-1", "DELETE", "owner-1", { deleteExpense: true });
  assert.equal(deleteExpense.status, 200);
  assert.equal(expenseDeleteCount, 1);
  assert.equal(updates[1].expenseId, null);
});

test("cảnh báo ngày cách ly và chỉ lưu thu hoạch sau khi xác nhận", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => ({ id: "cycle-1", farmId: "farm-1" }));
  stub(prisma, "$transaction", async (operation: (client: typeof prisma) => Promise<unknown>) => operation(prisma));
  stub(prisma.farmActivity, "findMany", async () => [{
    doneAt: new Date("2026-12-14T12:00:00Z"),
    productName: "Thuốc sinh học",
    target: "Nấm",
    preHarvestDays: 5,
  }]);
  let harvestCreateCount = 0;
  stub(prisma.harvest, "create", async ({ data }: { data: { cycleId: string } }) => {
    harvestCreateCount += 1;
    return { id: "harvest-1", ...data };
  });
  stub(prisma.harvest, "findFirst", async () => ({ harvestedAt: new Date("2026-12-16T12:00:00Z") }));
  const actualHarvestDates: (Date | null)[] = [];
  stub(prisma.farmCycle, "update", async ({ data }: { data: { actualHarvestDate: Date | null } }) => {
    actualHarvestDates.push(data.actualHarvestDate);
    return {};
  });
  stub(prisma.auditLog, "create", async () => ({}));
  const payload = {
    harvestedAt: "2026-12-16",
    gradeAKg: 10,
    gradeBKg: 5,
    gradeAPrice: 10000,
    gradeBPrice: 5000,
  };

  const warningResponse = await sendRequest("/api/farms/cycles/cycle-1/harvests", "POST", "owner-1", payload);
  const warning = await warningResponse.json() as { code: string; warnings: { productName: string; preHarvestDays: number }[] };

  assert.equal(warningResponse.status, 409);
  assert.equal(warning.code, "PRE_HARVEST_INTERVAL");
  assert.equal(warning.warnings[0].productName, "Thuốc sinh học");
  assert.equal(warning.warnings[0].preHarvestDays, 5);
  assert.equal(harvestCreateCount, 0);

  const confirmedResponse = await sendRequest("/api/farms/cycles/cycle-1/harvests", "POST", "owner-1", {
    ...payload,
    confirmQuarantineWarning: true,
  });

  assert.equal(confirmedResponse.status, 201);
  assert.equal(harvestCreateCount, 1);
  assert.equal(actualHarvestDates[0]?.toISOString(), "2026-12-16T12:00:00.000Z");

  stub(prisma.harvest, "findFirst", async () => ({
    id: "harvest-1",
    cycleId: "cycle-1",
    harvestedAt: new Date("2026-12-16T12:00:00Z"),
  }));
  let harvestUpdateCount = 0;
  stub(prisma.harvest, "update", async ({ data }: { data: { harvestedAt: Date } }) => {
    harvestUpdateCount += 1;
    return { id: "harvest-1", harvestedAt: data.harvestedAt };
  });

  const patchWarning = await sendRequest("/api/farms/cycles/cycle-1/harvests/harvest-1", "PATCH", "owner-1", {
    harvestedAt: "2026-12-16",
  });
  assert.equal(patchWarning.status, 409);
  assert.equal(harvestUpdateCount, 0);

  const patchConfirmed = await sendRequest("/api/farms/cycles/cycle-1/harvests/harvest-1", "PATCH", "owner-1", {
    harvestedAt: "2026-12-16",
    confirmQuarantineWarning: true,
  });
  assert.equal(patchConfirmed.status, 200);
  assert.equal(harvestUpdateCount, 1);
  assert.equal(actualHarvestDates.length, 2);
});

test("xuất Excel có tiếng Việt và số liệu khớp tổng quan, gồm công nợ", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async ({ where, include }: {
    where: { farm: { ownerId: string } };
    include: { activities: { where: { deletedAt: null } } };
  }) => {
    assert.equal(where.farm.ownerId, "owner-1");
    assert.deepEqual(include.activities.where, { deletedAt: null });
    return reportFixture(true);
  });
  stub(prisma.auditLog, "count", async () => 0);
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/farms/cycles/cycle-1/report.xlsx", "GET", "owner-1");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.match(response.headers.get("content-disposition") ?? "", /^attachment; filename="bao-cao-cycle-1\.xlsx"$/);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.arrayBuffer());
  const overview = workbook.getWorksheet("Tổng quan");
  assert.equal(overview?.getCell("B11").value, 12000);
  assert.equal(overview?.getCell("B12").value, 1000);
  assert.equal(overview?.getCell("B13").value, 11000);
  assert.equal(overview?.getCell("B14").value, 11600);
  assert.equal(overview?.getCell("B15").value, 600);
  const overviewLabels = overview?.getColumn(1).values.map(String) ?? [];
  assert.equal(overviewLabels.includes("Bắt đầu chong đèn"), false);
  assert.equal(overviewLabels.includes("Tiền điện (đã gồm VAT)"), false);
  assert.equal(workbook.getWorksheet("Đêm chong đèn"), undefined);
  assert.equal(workbook.getWorksheet("Công nợ")?.getCell("A2").value, "Đại lý Hai Lúa");
  assert.match(String(workbook.getWorksheet("Công nợ")?.getCell("H2").value), /Trả lần đầu/);
  assert.equal(workbook.getWorksheet("Nhật ký chăm sóc")?.getCell("B2").value, "Bón phân");
});

test("xuất PDF nhúng font Unicode và chấp nhận đợt rỗng", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => reportFixture(false));
  stub(prisma.auditLog, "count", async () => 0);
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/farms/cycles/cycle-1/report.pdf", "GET", "owner-1");
  const file = Buffer.from(await response.arrayBuffer());

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.match(response.headers.get("content-disposition") ?? "", /^attachment; filename="bao-cao-cycle-1\.pdf"$/);
  assert.equal(file.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(file.toString("latin1").includes("/FontFile2"), "PDF phải nhúng font TrueType Unicode.");
});

test("không xuất báo cáo cho đợt không thuộc tài khoản đang đăng nhập", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async ({ where }: { where: { farm: { ownerId: string } } }) => {
    assert.equal(where.farm.ownerId, "another-user");
    return null;
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/report.xlsx", "GET", "another-user");

  assert.equal(response.status, 404);
});

test("giới hạn xuất báo cáo năm lần trong một phút theo tài khoản", async () => {
  stubAuthenticatedUser();
  stub(prisma.farmCycle, "findFirst", async () => reportFixture(false));
  stub(prisma.auditLog, "count", async () => 5);
  let auditCreated = false;
  stub(prisma.auditLog, "create", async () => {
    auditCreated = true;
    return {};
  });

  const response = await sendRequest("/api/farms/cycles/cycle-1/report.pdf", "GET", "owner-1");
  const result = await response.json() as { message: string };

  assert.equal(response.status, 429);
  assert.match(result.message, /một phút/);
  assert.equal(auditCreated, false);
});
