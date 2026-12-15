---
name: dragonfarm-rules
description: Quy chuẩn kiến trúc, database và phong cách viết code đơn giản cho dự án quản lý vườn thanh long DragonFarm. Luôn áp dụng khi tạo API, sửa database hoặc viết giao diện cho DragonFarm.
---

# Quy chuẩn phát triển dự án DragonFarm

## 1. Phong cách code (Bắt buộc)
- **Ưu tiên sự đơn giản, dễ đọc:** Viết code thẳng thắn, dễ hiểu cho người mới. KHÔNG chia quá nhiều tầng trung gian phức tạp (không dùng Repository, Factory, hay Service rườm rà).
- **Comment tiếng Việt:** Giải thích ngắn gọn bằng tiếng Việt ở đầu mỗi route và các công thức tính toán.
- **Dữ liệu thật:** Tuyệt đối không tạo hardcoded mock data, luôn truy vấn từ database hoặc gọi API thật.

## 2. Kiến trúc Backend (`dragonfarm-api`)
- **Stack:** Node.js, Express, TypeScript (`CommonJS`), Prisma ORM (PostgreSQL), deploy Vercel Serverless qua `api/index.ts`.
- **Cấu trúc thư mục phẳng:**
  - `api/index.ts`: Khởi tạo Express, CORS, gắn routes và export `app`.
  - `src/db.ts`: Export biến `prisma` dùng chung.
  - `src/auth.ts`: Xử lý JWT token và phân quyền `ADMIN` vs `MEMBER`.
  - `src/calculations.ts`: Chứa các hàm tính toán nghiệp vụ thuần túy.
  - `src/routes/`: Chứa `auth.ts`, `farm.ts`, `admin.ts`.

## 3. Công thức nghiệp vụ cốt lõi
- **Điện 1 đêm (kWh):** `(bulbCount * bulbWattage * hoursPerNight) / 1000`.
- **Tiền điện cả đợt:** Tổng `kwhConsumed` của các đêm `ACTIVE` * `appliedPricePerKwh` * `(1 + vatPercent / 100)`.
- **Tổng vốn & Hòa vốn:** `Tổng vốn = Tiền điện + Tổng chi phí (FERTILIZER, PESTICIDE, LABOR, OTHER)`. `Giá hòa vốn = Math.ceil(Tổng vốn / estimatedYieldKg)`.
- **Lợi nhuận:** `Doanh thu = (gradeAKg * gradeAPrice) + (gradeBKg * gradeBPrice)`. `Lãi/Lỗ = Doanh thu - Tổng vốn`.
