import { ActivityType, ExpenseCategory, NightStatus } from "@prisma/client";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import path from "node:path";
import {
  calculateElectricityCost,
  calculateExpenseDebt,
  calculateExpenseSummary,
  calculateCycleFinancialSummary,
  type ExpenseSummaryLine,
} from "./calculations";

type ReportPayment = { amount: number; paidAt: Date; note: string | null };

export type ReportCycle = {
  id: string;
  name: string;
  startedAt: Date;
  endedAt: Date | null;
  cycleType: "NGHICH_VU" | "THUAN_VU";
  lightingStartDate: Date | null;
  budDate: Date | null;
  bloomDate: Date | null;
  expectedHarvestDate: Date | null;
  actualHarvestDate: Date | null;
  status: string;
  estimatedYieldKg: number;
  vatPercent: number;
  farm: { name: string };
  nights: Array<{
    nightDate: Date;
    status: NightStatus;
    kwhConsumed: number;
    appliedPricePerKwh: number;
  }>;
  expenses: Array<{
    id: string;
    category: ExpenseCategory;
    amount: number;
    occurredAt: Date;
    description: string | null;
    isCredit: boolean;
    supplierName: string | null;
    dueDate: Date | null;
    payments: ReportPayment[];
  }>;
  harvests: Array<{
    harvestedAt: Date;
    gradeAKg: number;
    gradeBKg: number;
    gradeAPrice: number;
    gradeBPrice: number;
  }>;
  activities: Array<{
    doneAt: Date;
    type: ActivityType;
    productName: string | null;
    quantity: number | null;
    unit: string | null;
    target: string | null;
    preHarvestDays: number | null;
    note: string | null;
    expense: { amount: number; description: string | null; supplierName: string | null } | null;
  }>;
};

function dateLabel(value: Date | null) {
  return value
    ? new Intl.DateTimeFormat("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(value)
    : "";
}

function excelDate(value: Date | null) {
  if (!value) return null;
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function moneyLabel(value: number) {
  return `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(value)} đ`;
}

const categoryLabels: Record<ExpenseCategory | "ELECTRICITY", string> = {
  FERTILIZER: "Phân bón",
  PESTICIDE: "Thuốc",
  LABOR: "Nhân công",
  OTHER: "Khác",
  ELECTRICITY: "Điện",
};

const activityLabels: Record<ActivityType, string> = {
  WATERING: "Tưới",
  FERTILIZER: "Bón phân",
  PRUNING: "Tỉa cành",
  SPRAYING: "Xịt thuốc",
  WEEDING: "Làm cỏ",
  OTHER: "Khác",
};

export function createCycleReport(cycle: ReportCycle) {
  const expenses = cycle.expenses.map((expense) => ({
    ...expense,
    ...calculateExpenseDebt(expense),
  }));
  const electricityCost = cycle.cycleType === "NGHICH_VU"
    ? calculateElectricityCost(cycle.nights, cycle.vatPercent)
    : 0;
  const totalExpenseAmount = expenses.reduce((total, expense) => total + expense.amount, 0);
  const financials = calculateCycleFinancialSummary(
    electricityCost,
    cycle.expenses,
    cycle.harvests,
    cycle.estimatedYieldKg,
  );
  const summaryLines: ExpenseSummaryLine[] = expenses.map((expense) => ({
    key: expense.category,
    label: categoryLabels[expense.category],
    amount: expense.amount,
    paidAmount: expense.paidAmount,
    debtAmount: Math.max(0, expense.remainingAmount),
  }));
  const activeNights = cycle.cycleType === "NGHICH_VU"
    ? cycle.nights.filter((night) => night.status === "ACTIVE")
    : [];
  if (activeNights.length) {
    summaryLines.push({
      key: "ELECTRICITY",
      label: "Điện",
      amount: electricityCost,
      paidAmount: electricityCost,
      debtAmount: 0,
      count: activeNights.length,
    });
  }
  const expenseGroups = calculateExpenseSummary(summaryLines, "category").groups;

  return {
    cycle,
    expenses,
    electricityCost,
    totalExpenseAmount,
    totalCost: financials.totalCapital,
    revenue: financials.revenue,
    bookProfit: financials.bookProfit,
    cashProfit: financials.cashProfit,
    totalDebt: financials.totalDebt,
    breakEvenPrice: financials.breakEvenPrice,
    expenseGroups,
  };
}

function styleWorksheet(sheet: ExcelJS.Worksheet) {
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF166534" } };
  header.alignment = { vertical: "middle", wrapText: true };
  header.height = 28;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) row.alignment = { vertical: "top", wrapText: true };
  });
  sheet.autoFilter = { from: "A1", to: `${sheet.getColumn(sheet.columnCount).letter}1` };
}

function addMoneyFormat(sheet: ExcelJS.Worksheet, columns: number[]) {
  for (const column of columns) {
    sheet.getColumn(column).numFmt = '#,##0 "đ"';
  }
}

export async function buildCycleExcel(report: ReturnType<typeof createCycleReport>) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DragonFarm";
  workbook.created = new Date();

  const overview = workbook.addWorksheet("Tổng quan");
  overview.columns = [{ width: 30 }, { width: 34 }];
  const overviewRows: Array<[string, string | number | Date | null]> = [
    ["Chỉ số", "Giá trị"],
    ["Vườn", report.cycle.farm.name],
    ["Đợt canh tác", report.cycle.name],
    ["Loại đợt", report.cycle.cycleType === "NGHICH_VU" ? "Vụ chong đèn" : "Vụ trái mùa"],
    ["Ngày bắt đầu", excelDate(report.cycle.startedAt)],
    ["Ngày kết thúc", excelDate(report.cycle.endedAt)],
    ...(report.cycle.cycleType === "NGHICH_VU"
      ? [["Bắt đầu chong đèn", excelDate(report.cycle.lightingStartDate)] as [string, Date | null]]
      : []),
    ["Thấy nụ", excelDate(report.cycle.budDate)],
    ["Nở hoa", excelDate(report.cycle.bloomDate)],
    ["Dự kiến hái", excelDate(report.cycle.expectedHarvestDate)],
    ["Thu hoạch thực tế", excelDate(report.cycle.actualHarvestDate)],
    ["Doanh thu", report.revenue],
    [report.cycle.cycleType === "NGHICH_VU" ? "Tổng chi phí (gồm điện)" : "Tổng chi phí", report.totalCost],
    ["Lãi/lỗ sổ sách", report.bookProfit],
    ["Lãi/lỗ tiền mặt", report.cashProfit],
    ["Tổng nợ còn lại", report.totalDebt],
    ["Giá hòa vốn / kg", report.breakEvenPrice],
    ["Chi phí khác", report.totalExpenseAmount],
    ["Ngày xuất báo cáo", excelDate(new Date())],
  ];
  if (report.cycle.cycleType === "NGHICH_VU") {
    overviewRows.splice(17, 0, ["Tiền điện (đã gồm VAT)", report.electricityCost]);
  }
  overview.addRows(overviewRows);
  overview.getColumn(2).numFmt = '#,##0 "đ"';
  const overviewDateLabels = new Set([
    "Ngày bắt đầu",
    "Ngày kết thúc",
    "Bắt đầu chong đèn",
    "Thấy nụ",
    "Nở hoa",
    "Dự kiến hái",
    "Thu hoạch thực tế",
    "Ngày xuất báo cáo",
  ]);
  overview.eachRow((row, rowNumber) => {
    if (rowNumber > 1 && overviewDateLabels.has(String(row.getCell(1).value))) {
      row.getCell(2).numFmt = "dd/mm/yyyy";
    }
  });
  styleWorksheet(overview);

  const expenses = workbook.addWorksheet("Chi phí");
  expenses.columns = [
    { header: "Ngày chi", key: "date", width: 14 },
    { header: "Nhóm", key: "category", width: 18 },
    { header: "Mô tả", key: "description", width: 34 },
    { header: "Số tiền", key: "amount", width: 18 },
    { header: "Mua chịu", key: "credit", width: 14 },
    { header: "Đại lý", key: "supplier", width: 24 },
    { header: "Đã trả", key: "paid", width: 18 },
    { header: "Còn nợ", key: "debt", width: 18 },
  ];
  report.expenses.forEach((expense) => expenses.addRow({
    date: excelDate(expense.occurredAt),
    category: categoryLabels[expense.category],
    description: expense.description ?? "",
    amount: expense.amount,
    credit: expense.isCredit ? "Có" : "Không",
    supplier: expense.supplierName ?? "",
    paid: expense.paidAmount,
    debt: Math.max(0, expense.remainingAmount),
  }));
  expenses.getColumn("date").numFmt = "dd/mm/yyyy";
  addMoneyFormat(expenses, [4, 7, 8]);
  styleWorksheet(expenses);

  const debts = workbook.addWorksheet("Công nợ");
  debts.columns = [
    { header: "Đại lý", key: "supplier", width: 24 },
    { header: "Ngày chi", key: "date", width: 14 },
    { header: "Khoản chi", key: "description", width: 28 },
    { header: "Tiền mua", key: "amount", width: 18 },
    { header: "Đã trả", key: "paid", width: 18 },
    { header: "Còn nợ", key: "debt", width: 18 },
    { header: "Hạn trả", key: "dueDate", width: 14 },
    { header: "Lịch sử trả tiền", key: "payments", width: 48 },
  ];
  report.expenses.filter((expense) => expense.isCredit).forEach((expense) => debts.addRow({
    supplier: expense.supplierName ?? "Chưa ghi tên",
    date: excelDate(expense.occurredAt),
    description: expense.description ?? "",
    amount: expense.amount,
    paid: expense.paidAmount,
    debt: Math.max(0, expense.remainingAmount),
    dueDate: excelDate(expense.dueDate),
    payments: expense.payments.map((payment) =>
      `${dateLabel(payment.paidAt)} - ${moneyLabel(payment.amount)}${payment.note ? ` (${payment.note})` : ""}`,
    ).join("\n"),
  }));
  debts.getColumn("date").numFmt = "dd/mm/yyyy";
  debts.getColumn("dueDate").numFmt = "dd/mm/yyyy";
  debts.getColumn("payments").alignment = { vertical: "top", wrapText: true };
  addMoneyFormat(debts, [4, 5, 6]);
  styleWorksheet(debts);

  const harvests = workbook.addWorksheet("Thu hoạch");
  harvests.columns = [
    { header: "Ngày thu hoạch", key: "date", width: 16 },
    { header: "Loại 1 (kg)", key: "gradeAKg", width: 16 },
    { header: "Giá loại 1", key: "gradeAPrice", width: 18 },
    { header: "Loại 2 (kg)", key: "gradeBKg", width: 16 },
    { header: "Giá loại 2", key: "gradeBPrice", width: 18 },
    { header: "Doanh thu", key: "revenue", width: 20 },
  ];
  report.cycle.harvests.forEach((harvest) => harvests.addRow({
    date: excelDate(harvest.harvestedAt),
    gradeAKg: harvest.gradeAKg,
    gradeAPrice: harvest.gradeAPrice,
    gradeBKg: harvest.gradeBKg,
    gradeBPrice: harvest.gradeBPrice,
    revenue: harvest.gradeAKg * harvest.gradeAPrice + harvest.gradeBKg * harvest.gradeBPrice,
  }));
  harvests.getColumn("date").numFmt = "dd/mm/yyyy";
  addMoneyFormat(harvests, [3, 5, 6]);
  styleWorksheet(harvests);

  const activities = workbook.addWorksheet("Nhật ký chăm sóc");
  activities.columns = [
    { header: "Ngày", key: "date", width: 14 },
    { header: "Việc làm", key: "type", width: 20 },
    { header: "Sản phẩm", key: "product", width: 24 },
    { header: "Số lượng", key: "quantity", width: 14 },
    { header: "Đơn vị", key: "unit", width: 14 },
    { header: "Trị bệnh/sâu", key: "target", width: 24 },
    { header: "Cách ly (ngày)", key: "preHarvestDays", width: 16 },
    { header: "Ghi chú", key: "note", width: 34 },
    { header: "Chi phí kèm", key: "expense", width: 18 },
  ];
  report.cycle.activities.forEach((activity) => activities.addRow({
    date: excelDate(activity.doneAt),
    type: activityLabels[activity.type],
    product: activity.productName ?? "",
    quantity: activity.quantity,
    unit: activity.unit ?? "",
    target: activity.target ?? "",
    preHarvestDays: activity.preHarvestDays,
    note: activity.note ?? "",
    expense: activity.expense?.amount ?? null,
  }));
  activities.getColumn("date").numFmt = "dd/mm/yyyy";
  addMoneyFormat(activities, [9]);
  styleWorksheet(activities);

  if (report.cycle.cycleType === "NGHICH_VU") {
    const nights = workbook.addWorksheet("Đêm chong đèn");
    nights.columns = [
      { header: "Ngày", key: "date", width: 14 },
      { header: "Trạng thái", key: "status", width: 16 },
      { header: "Điện tiêu thụ (kWh)", key: "kwh", width: 22 },
      { header: "Giá điện / kWh", key: "price", width: 20 },
      { header: "Tiền điện (gồm VAT)", key: "cost", width: 24 },
    ];
    report.cycle.nights.forEach((night) => nights.addRow({
      date: excelDate(night.nightDate),
      status: night.status === "ACTIVE" ? "Đang tính điện" : night.status === "CANCELLED" ? "Đã hủy" : "Hoàn tất",
      kwh: night.kwhConsumed,
      price: night.appliedPricePerKwh,
      cost: night.status === "ACTIVE" ? night.kwhConsumed * night.appliedPricePerKwh * (1 + report.cycle.vatPercent / 100) : 0,
    }));
    nights.getColumn("date").numFmt = "dd/mm/yyyy";
    addMoneyFormat(nights, [4, 5]);
    styleWorksheet(nights);
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function buildCyclePdf(report: ReturnType<typeof createCycleReport>) {
  const fontPath = path.resolve(process.cwd(), "assets", "fonts", "NotoSans-VF.ttf");
  return new Promise<Buffer>((resolve, reject) => {
    const document = new PDFDocument({ size: "A4", margin: 38 });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
    document.registerFont("NotoSans", fontPath);
    document.font("NotoSans").fillColor("#14532d");
    document.fontSize(20).text("BÁO CÁO VỤ MÙA");
    document.moveDown(0.25);
    document.fontSize(13).text(`${report.cycle.farm.name} · ${report.cycle.name}`);
    document.fontSize(9).fillColor("#475569")
      .text(`Loại đợt: ${report.cycle.cycleType === "NGHICH_VU" ? "Vụ chong đèn" : "Vụ trái mùa"} · Bắt đầu ${dateLabel(report.cycle.startedAt)} · Xuất ngày ${dateLabel(new Date())}`);
    const cycleMilestones = [
      ...(report.cycle.cycleType === "NGHICH_VU"
        ? [`Chong đèn: ${dateLabel(report.cycle.lightingStartDate)}`]
        : []),
      `Thấy nụ: ${dateLabel(report.cycle.budDate)}`,
      `Nở hoa: ${dateLabel(report.cycle.bloomDate)}`,
      `Dự kiến hái: ${dateLabel(report.cycle.expectedHarvestDate)}`,
      `Thu hoạch thực tế: ${dateLabel(report.cycle.actualHarvestDate)}`,
    ].filter((milestone) => !milestone.endsWith(": "));
    if (cycleMilestones.length) {
      document.fontSize(9).text(cycleMilestones.join(" · "));
    }
    document.moveDown(0.8);

    const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const drawTable = (headers: string[], rows: string[][], widths: number[]) => {
      const drawHeader = () => {
        const top = document.y;
        let left = document.page.margins.left;
        document.font("NotoSans").fontSize(8).fillColor("#14532d");
        headers.forEach((header, index) => {
          document.rect(left, top, widths[index], 24).fillAndStroke("#e8f2e9", "#cbd5cf");
          document.text(header, left + 5, top + 6, { width: widths[index] - 10, height: 14, lineBreak: false });
          left += widths[index];
        });
        document.y = top + 24;
      };
      const nextPage = () => {
        document.addPage();
        document.font("NotoSans").fontSize(9).fillColor("#475569");
        drawHeader();
      };
      drawHeader();
      const visibleRows = rows.length ? rows : [["Chưa có dữ liệu", ...headers.slice(1).map(() => "")]];
      for (const row of visibleRows) {
        document.font("NotoSans").fontSize(8);
        const rowHeight = Math.max(24, ...row.map((cell, index) =>
          document.heightOfString(cell || "-", { width: widths[index] - 10 }) + 10,
        ));
        if (document.y + rowHeight > document.page.height - document.page.margins.bottom) nextPage();
        const top = document.y;
        let left = document.page.margins.left;
        row.forEach((cell, index) => {
          document.rect(left, top, widths[index], rowHeight).stroke("#d8e0db");
          document.fillColor("#26352d").text(cell || "-", left + 5, top + 5, {
            width: widths[index] - 10,
            height: rowHeight - 8,
          });
          left += widths[index];
        });
        document.y = top + rowHeight;
      }
      document.moveDown(0.8);
    };
    const drawSectionTitle = (title: string) => {
      if (document.y + 32 > document.page.height - document.page.margins.bottom) document.addPage();
      document.font("NotoSans").fontSize(12).fillColor("#14532d").text(title);
      document.moveDown(0.35);
    };

    drawSectionTitle("Chỉ số chính");
    drawTable(
      ["Chỉ số", "Giá trị"],
      [
        ["Doanh thu", moneyLabel(report.revenue)],
        ["Tổng chi phí (gồm điện)", moneyLabel(report.totalCost)],
        ["Lãi/lỗ sổ sách", moneyLabel(report.bookProfit)],
        ["Lãi/lỗ tiền mặt", moneyLabel(report.cashProfit)],
        ["Nợ còn lại", moneyLabel(report.totalDebt)],
        ["Giá hòa vốn / kg", report.breakEvenPrice === null ? "Chưa xác định" : moneyLabel(report.breakEvenPrice)],
      ],
      [contentWidth * 0.58, contentWidth * 0.42],
    );

    drawSectionTitle("Chi phí theo nhóm");
    drawTable(
      ["Nhóm", "Số tiền"],
      report.expenseGroups.map((group) => [group.label, moneyLabel(group.amount)]),
      [contentWidth * 0.58, contentWidth * 0.42],
    );

    drawSectionTitle("Thu hoạch");
    const gradeAKg = report.cycle.harvests.reduce((total, harvest) => total + harvest.gradeAKg, 0);
    const gradeBKg = report.cycle.harvests.reduce((total, harvest) => total + harvest.gradeBKg, 0);
    const gradeARevenue = report.cycle.harvests.reduce((total, harvest) => total + harvest.gradeAKg * harvest.gradeAPrice, 0);
    const gradeBRevenue = report.cycle.harvests.reduce((total, harvest) => total + harvest.gradeBKg * harvest.gradeBPrice, 0);
    drawTable(
      ["Loại trái", "Sản lượng", "Doanh thu"],
      [
        ["Loại 1", `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(gradeAKg)} kg`, moneyLabel(gradeARevenue)],
        ["Loại 2", `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(gradeBKg)} kg`, moneyLabel(gradeBRevenue)],
        ["Tổng", `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(gradeAKg + gradeBKg)} kg`, moneyLabel(gradeARevenue + gradeBRevenue)],
      ],
      [contentWidth * 0.3, contentWidth * 0.34, contentWidth * 0.36],
    );

    const debtGroups = new Map<string, { amount: number; count: number }>();
    report.expenses.filter((expense) => expense.isCredit && expense.remainingAmount > 0).forEach((expense) => {
      const supplier = expense.supplierName?.trim() || "Chưa ghi tên";
      const group = debtGroups.get(supplier) ?? { amount: 0, count: 0 };
      group.amount += expense.remainingAmount;
      group.count += 1;
      debtGroups.set(supplier, group);
    });
    drawSectionTitle("Nợ còn lại theo đại lý");
    drawTable(
      ["Đại lý", "Số khoản", "Còn nợ"],
      [...debtGroups.entries()].map(([supplier, debt]) => [supplier, String(debt.count), moneyLabel(debt.amount)]),
      [contentWidth * 0.46, contentWidth * 0.2, contentWidth * 0.34],
    );

    document.end();
  });
}
