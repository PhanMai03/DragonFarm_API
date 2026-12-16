# DragonFarm API

API backend quản lý vườn thanh long: tài khoản, vụ chong đèn/vụ trái mùa, mốc vụ, chi phí/công nợ, thu hoạch, nhật ký chăm sóc và báo cáo.

## Công nghệ

- Node.js + Express 5
- TypeScript (`CommonJS`)
- PostgreSQL + Prisma ORM
- JWT Bearer Token
- bcryptjs
- CORS
- Vercel Serverless

## Tính năng hiện có

### Xác thực và tài khoản

- Đăng ký bằng số điện thoại Việt Nam chuẩn hóa về `84xxxxxxxxx`.
- Tài khoản cũ chưa gán số vẫn đăng nhập bằng email hoặc mã đăng nhập cũ đang lưu; ADMIN có thể gán số mới sau khi xác minh chủ tài khoản.
- Đổi mật khẩu khi đang đăng nhập; đổi hoặc đặt lại mật khẩu sẽ thu hồi JWT cũ.
- Quên mật khẩu bằng OTP SMS dùng một lần, hết hạn sau 10 phút và giới hạn số lần thử/gửi.
- ADMIN có thể tạo mật khẩu tạm một lần cho tài khoản.
- Mật khẩu được mã hóa bằng bcrypt.
- Cấp JWT token sau đăng ký hoặc đăng nhập.
- Lấy thông tin tài khoản đang đăng nhập.
- Phân quyền `MEMBER` và `ADMIN`.

### Quản lý vườn

- Thành viên xem các vườn do mình sở hữu.
- Tạo vườn với tên, diện tích và mô tả.
- Tạo đợt canh tác trong vườn.
- Chọn loại đợt: `NGHICH_VU` (vụ chong đèn) hoặc `THUAN_VU` (vụ trái mùa); đợt cũ mặc định là `NGHICH_VU`.
- Lưu cấu hình đèn cho vụ chong đèn; vụ trái mùa không yêu cầu thông số đèn.
- Ghi các mốc bắt đầu chong đèn, thấy nụ, nở hoa, dự kiến hái và thu hoạch thực tế.
- Ngày thu hoạch thực tế tự đồng bộ theo lần thu hoạch mới nhất sau khi đã có bản ghi thu hoạch.
- Kiểm tra quyền sở hữu trước khi ghi dữ liệu vào vườn hoặc đợt canh tác.
- Sửa thông tin vườn và đợt canh tác; chỉ xóa vườn/đợt khi không còn dữ liệu con.

### Quản lý chong đèn

- Ghi nhận đêm chong đèn theo ngày.
- Tự tính kWh tiêu thụ từ số bóng, công suất và số giờ chiếu sáng.
- Ghi nhận giá điện áp dụng cho từng đêm.
- Bật/tắt đêm chong đèn bằng trạng thái `ACTIVE` hoặc `CANCELLED`.
- Chỉ các đêm `ACTIVE` của vụ chong đèn được tính vào chi phí điện.
- Vụ trái mùa không có tab ghi đêm và API từ chối tạo đêm chong đèn.

### Quản lý chi phí

- Ghi nhận chi phí theo ngày.
- Hỗ trợ trả ngay hoặc mua chịu, tên đại lý, hạn trả và thanh toán nhiều lần.
- Xem tổng nợ theo đại lý; lọc công nợ theo vườn hoặc đợt.
- Hỗ trợ 4 nhóm chi phí:
  - `FERTILIZER`: phân bón
  - `PESTICIDE`: thuốc
  - `LABOR`: nhân công
  - `OTHER`: chi phí khác

### Quản lý thu hoạch

- Ghi nhận thu hoạch theo ngày.
- Lưu sản lượng loại A và loại B.
- Lưu giá bán thực tế cho loại A và loại B.
- Cảnh báo khi ngày thu hoạch chưa đủ thời gian cách ly sau lần xịt thuốc gần nhất; người dùng có thể xác nhận vẫn lưu.

### Nhật ký chăm sóc vườn

- Ghi việc tưới, bón phân, tỉa cành, xịt thuốc, làm cỏ và việc khác theo đợt.
- Lưu ngày, sản phẩm, số lượng/đơn vị, đối tượng xử lý, ghi chú và thời gian cách ly.
- Bón phân/xịt thuốc có thể tạo chi phí tiền mặt hoặc mua chịu trong cùng transaction.
- Có gợi ý tên phân/thuốc và đơn vị đã dùng gần đây.
- Xóa mềm hoạt động; chi phí liên kết chỉ bị xóa khi người dùng chọn rõ ràng. Việc xóa chi phí cũng xóa các lần thanh toán của khoản đó.
- Chỉ hoạt động chưa xóa được dùng cho dòng thời gian, gợi ý, cảnh báo cách ly và số liệu lần chăm gần nhất.

### Tính toán kinh doanh

- Tính kWh cho một đêm:
  `số bóng × công suất bóng (W) × số giờ / 1000`
- Tính tiền điện của các đêm `ACTIVE`, có cộng VAT.
- Tính tổng vốn:
  `tiền điện + tổng chi phí phân bón + thuốc + nhân công + chi phí khác`
- Tính giá hòa vốn:
  `làm tròn lên(tổng vốn / sản lượng dự kiến)`
- Tính doanh thu từ sản lượng loại A và loại B.
- Tính lãi/lỗ:
  `doanh thu - tổng vốn`
- Tách lãi/lỗ sổ sách, lãi/lỗ tiền mặt và tổng nợ còn lại; với dữ liệu hợp lệ:
  `lãi tiền mặt - lãi sổ sách = tổng nợ còn lại`
- Tổng hợp chi phí theo nhóm hoặc tháng; tách phần đã trả và còn nợ.
- Tiền điện được đưa vào nhóm riêng, chỉ lấy đêm `ACTIVE` và áp VAT theo từng đợt.
- Xuất báo cáo Excel đầy đủ hoặc PDF gọn cho từng đợt canh tác.

### Quản trị

Chỉ tài khoản có role `ADMIN` mới truy cập được các endpoint quản trị:

- Xem danh sách tài khoản.
- Xem toàn bộ vườn cùng chủ sở hữu và số đợt canh tác.
- Xem tổng quan số người dùng, vườn, đợt canh tác và tổng chi phí.

## Cấu trúc thư mục

```text
api/
  index.ts          # Express app dùng cho Vercel
src/
  server.ts         # Chạy API ở môi trường local
  db.ts             # Prisma PostgreSQL client
  auth.ts           # JWT và phân quyền
  calculations.ts   # Công thức tính điện, vốn, hòa vốn, lợi nhuận
  routes/
    auth.ts         # Đăng ký, đăng nhập, tài khoản hiện tại
    farm.ts         # Vườn, đợt canh tác, chi phí, thu hoạch
    admin.ts        # Chức năng quản trị
prisma/
  schema.prisma     # Model và enum
  seed.ts           # Tạo tài khoản quản trị
  migrations/       # Migration database
```

## Yêu cầu môi trường

- Node.js 20 trở lên
- PostgreSQL
- npm

## Biến môi trường

Tạo file `.env` tại thư mục gốc:

```env
DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DATABASE"
JWT_SECRET="chuoi_bi_mat_rat_dai"
JWT_EXPIRES_IN="7d"
CORS_ORIGIN="http://localhost:5173,http://localhost:8081"
PORT=3000

# OTP: chỉ dùng ConsoleSmsProvider ngoài production
SMS_PROVIDER="console"
OTP_HASH_SECRET="chuoi_bi_mat_dai_khac"

# Production SMS qua eSMS (không commit các khóa này)
# SMS_PROVIDER="esms"
# ESMS_API_KEY="..."
# ESMS_SECRET_KEY="..."
# ESMS_BRANDNAME="..."

# Dùng cho prisma db seed
SEED_ADMIN_EMAIL="admin@example.com"
SEED_ADMIN_PASSWORD="mat-khau-tai-khoan-admin"
SEED_ADMIN_NAME="Quản trị viên"
```

`CORS_ORIGIN` có thể chứa nhiều domain, phân tách bằng dấu phẩy. Nếu không đặt, API cho phép origin theo cấu hình mặc định của Express CORS.

## Cài đặt và chạy local

```bash
npm install
npx prisma generate
npx prisma migrate dev
npm run dev
```

API local mặc định chạy tại `http://localhost:3000`.

Kiểm tra trạng thái:

```http
GET http://localhost:3000/
```

Kết quả mẫu:

```json
{
  "name": "dragonfarm-api",
  "status": "ok"
}
```

Ví dụ ghi việc bón phân kèm chi phí mua chịu:

```json
{
  "type": "FERTILIZER",
  "doneAt": "2026-12-16",
  "productName": "Phân gà",
  "quantity": 3,
  "unit": "bao",
  "note": "Bón quanh gốc",
  "expense": {
    "amount": 1500000,
    "isCredit": true,
    "supplierName": "Đại lý Hai Lúa",
    "dueDate": "2027-01-15"
  }
}
```

Khi API trả cảnh báo cách ly thu hoạch (`409`), response có `warnings` gồm tên thuốc, ngày xịt, số ngày đã qua, số ngày cách ly và ngày đủ điều kiện. Gửi lại cùng dữ liệu với `"confirmQuarantineWarning": true` chỉ khi người dùng xác nhận bỏ qua cảnh báo.

Xóa hoạt động không tự động xóa chi phí. Gửi `{"deleteExpense": true}` chỉ sau khi người dùng xác nhận; nếu chi phí có thanh toán, các lần thanh toán cũng sẽ bị xóa.

### Migration nhật ký chăm sóc

Migration `20261216150000_add_farm_activities` thêm bảng hoạt động, enum và quan hệ tương thích với dữ liệu hiện có. Đợt canh tác và khoản chi cũ không bị sửa. Đã áp dụng bằng `prisma migrate deploy` vào database dev đã xác nhận; production chưa được thay đổi.

Migration `20261216160000_add_activity_cycle_stage` thêm trường `FarmActivity.stage` nullable và enum `CycleStage`; đã áp dụng trên Neon dev, production chưa thay đổi. Dữ liệu hoạt động cũ vẫn hợp lệ. Giai đoạn có thể là `RECOVERY`, `LIGHTING` hoặc `FRUIT_GROWING`. Nếu không gửi khi tạo hoạt động, API gợi ý theo `lightingStartDate`/`bloomDate`; đợt trái mùa không nhận `LIGHTING`.

- Với database local mới/được đồng bộ migration: `npx prisma migrate deploy`, sau đó `npx prisma generate`.
- Khi phát triển migration mới: `npx prisma migrate dev --name <ten_migration>`, sau đó `npx prisma generate`.
- Production chỉ dùng `npx prisma migrate deploy` sau khi backup và được duyệt; tuyệt đối không dùng lệnh reset.

Lịch sử migration cũ của repository chưa dựng được shadow database trống khi chạy `migrate dev`; nếu gặp lỗi này, không reset database. Kiểm tra database target và migration history trước khi chọn cách tạo migration.

## Tạo tài khoản quản trị

Chạy sau khi đã cấu hình đầy đủ các biến `SEED_ADMIN_*`:

```bash
npm run db:seed
```

### Migration công nợ

Sau khi sửa schema công nợ (thêm field mua chịu và bảng thanh toán):

```bash
npx prisma generate
npx prisma migrate dev --name add_expense_credit_payments
```

Lệnh `prisma migrate dev` dùng khi phát triển để tạo migration mới và áp dụng vào database local. Trong production không reset dữ liệu; dùng:

```bash
npx prisma migrate deploy
npx prisma generate
```

Migration công nợ đặt `isCredit=false` cho mọi chi phí cũ. `supplierName` và `dueDate` có thể trống; dữ liệu chi phí cũ không được đổi thành mua chịu.

Tài khoản seed được đặt role `ADMIN`. Khi chạy lại seed, API cập nhật lại tên, mật khẩu và role của tài khoản theo email được cấu hình.

## Xác thực API

Các endpoint cần đăng nhập phải gửi header:

```http
Authorization: Bearer <JWT_TOKEN>
Content-Type: application/json
```

## Danh sách endpoint

### Hệ thống

| Method | Endpoint | Quyền | Mô tả |
|---|---|---|---|
| `GET` | `/` | Công khai | Kiểm tra API hoạt động |

### Xác thực

| Method | Endpoint | Quyền | Mô tả |
|---|---|---|---|
| `POST` | `/api/auth/register` | Công khai | Đăng ký tài khoản MEMBER |
| `POST` | `/api/auth/login` | Công khai | Đăng nhập bằng số điện thoại; email/mã cũ được hỗ trợ trong giai đoạn chuyển tiếp |
| `GET` | `/api/auth/me` | JWT | Lấy tài khoản hiện tại |
| `POST` | `/api/auth/change-password` | JWT | Đổi mật khẩu bằng mật khẩu hiện tại |
| `POST` | `/api/auth/refresh` | JWT | Cấp JWT mới |
| `POST` | `/api/auth/forgot-password` | Công khai | Gửi OTP SMS; phản hồi không tiết lộ tài khoản tồn tại |
| `POST` | `/api/auth/reset-password` | Công khai | Đặt lại mật khẩu bằng OTP SMS |

Body đăng ký:

```json
{
  "phone": "0901234567",
  "password": "123456",
  "name": "Nguyễn Văn A"
}
```

Gửi `phone` theo dạng `0912345678`, `+84912345678` hoặc `84912345678`. Trong giai đoạn chuyển tiếp, email cũ và giá trị định danh cũ đã lưu nguyên dạng trong trường `phone` vẫn có thể đăng nhập; ADMIN cần cập nhật số di động hợp lệ cho các tài khoản có giá trị cũ không chuẩn hóa được.

Body đăng nhập:

```json
{
  "phone": "0901234567",
  "password": "123456"
}
```

Body đổi mật khẩu:

```json
{
  "currentPassword": "123456",
  "newPassword": "matkhau-moi"
}
```

Body quên mật khẩu:

```json
{
  "phone": "0912345678"
}
```

Body đặt lại mật khẩu:

```json
{
  "phone": "0912345678",
  "code": "123456",
  "newPassword": "matkhau-moi"
}
```

### Chuyển xác thực sang số điện thoại và SMS

Migration `20261216132000_add_phone_auth_otp` giữ nguyên `email` và `phone` nullable hiện có, thêm `tokenVersion` cùng bảng OTP; không xóa hoặc sửa tài khoản cũ. Sau khi sao lưu và xác nhận đúng database:

- Local/dev: `npx prisma migrate dev` rồi `npx prisma generate`.
- Production: chỉ chạy `npx prisma migrate deploy` trong quy trình phát hành đã được duyệt; tuyệt đối không dùng lệnh reset.
- ADMIN xác minh người dùng rồi gán số ở mục **Tài khoản**. Đăng nhập email tiếp tục hoạt động cho tài khoản chưa có số; sau khi gán, dùng số điện thoại.

`SMS_PROVIDER=console` chỉ dành cho local/dev; OTP xuất hiện trong log API, không dùng ở production. Production cần chọn `SMS_PROVIDER=esms` và cấu hình `ESMS_API_KEY`, `ESMS_SECRET_KEY`, `ESMS_BRANDNAME`, cùng `OTP_HASH_SECRET` và `JWT_SECRET`. Cần đăng ký/duyệt Brandname phù hợp trước khi gửi SMS thật. Giá, hồ sơ/điều kiện và thời gian duyệt thay đổi theo nhà cung cấp — **mình cần kiểm tra lại giá hiện hành**. Không có khóa bí mật nào được lưu trong mã nguồn.

### Vườn và canh tác

| Method | Endpoint | Quyền | Mô tả |
|---|---|---|---|
| `GET` | `/api/farms` | MEMBER/ADMIN | Lấy vườn do tài khoản sở hữu |
| `POST` | `/api/farms` | MEMBER/ADMIN | Tạo vườn |
| `GET` | `/api/farms/:farmId` | MEMBER/ADMIN | Xem chi tiết vườn |
| `GET` | `/api/farms/:farmId/deletion-check` | MEMBER/ADMIN | Kiểm tra dữ liệu con trước khi xóa vườn |
| `PATCH` | `/api/farms/:farmId` | MEMBER/ADMIN | Cập nhật vườn |
| `DELETE` | `/api/farms/:farmId` | MEMBER/ADMIN | Xóa vườn nếu không còn đợt/dữ liệu con |
| `POST` | `/api/farms/:farmId/cycles` | MEMBER/ADMIN | Tạo đợt canh tác |
| `GET` | `/api/farms/cycles/:cycleId` | MEMBER/ADMIN | Xem chi tiết đợt canh tác |
| `GET` | `/api/farms/cycles/:cycleId/deletion-check` | MEMBER/ADMIN | Kiểm tra dữ liệu con trước khi xóa đợt |
| `PATCH` | `/api/farms/cycles/:cycleId` | MEMBER/ADMIN | Cập nhật đợt canh tác |
| `DELETE` | `/api/farms/cycles/:cycleId` | MEMBER/ADMIN | Xóa đợt nếu không còn đêm/chi phí/thu hoạch |
| `POST` | `/api/farms/cycles/:cycleId/nights` | MEMBER/ADMIN | Ghi nhận đêm chong đèn |
| `GET` | `/api/farms/cycles/:cycleId/nights` | MEMBER/ADMIN | Danh sách đêm chong đèn |
| `PATCH` | `/api/farms/cycles/:cycleId/nights/:nightId` | MEMBER/ADMIN | Cập nhật đêm chong đèn |
| `DELETE` | `/api/farms/cycles/:cycleId/nights/:nightId` | MEMBER/ADMIN | Xóa đêm chong đèn |
| `POST` | `/api/farms/cycles/:cycleId/expenses` | MEMBER/ADMIN | Ghi chi phí |
| `GET` | `/api/farms/cycles/:cycleId/expenses` | MEMBER/ADMIN | Danh sách chi phí |
| `PATCH` | `/api/farms/cycles/:cycleId/expenses/:expenseId` | MEMBER/ADMIN | Cập nhật chi phí |
| `DELETE` | `/api/farms/cycles/:cycleId/expenses/:expenseId` | MEMBER/ADMIN | Xóa chi phí |
| `POST` | `/api/farms/cycles/:cycleId/harvests` | MEMBER/ADMIN | Ghi thu hoạch; trả `409 PRE_HARVEST_INTERVAL` nếu chưa đủ ngày cách ly |
| `GET` | `/api/farms/cycles/:cycleId/harvests` | MEMBER/ADMIN | Danh sách thu hoạch |
| `PATCH` | `/api/farms/cycles/:cycleId/harvests/:harvestId` | MEMBER/ADMIN | Cập nhật thu hoạch |
| `DELETE` | `/api/farms/cycles/:cycleId/harvests/:harvestId` | MEMBER/ADMIN | Xóa thu hoạch |
| `GET` | `/api/farms/cycles/:cycleId/summary` | MEMBER/ADMIN | Xem báo cáo đợt canh tác |
| `GET` | `/api/farms/cycles/:cycleId/report.xlsx` | MEMBER/ADMIN | Tải báo cáo Excel của đợt |
| `GET` | `/api/farms/cycles/:cycleId/report.pdf` | MEMBER/ADMIN | Tải báo cáo PDF có font tiếng Việt |
| `GET` | `/api/farms/cycles/:cycleId/expense-summary?groupBy=` | MEMBER/ADMIN | Tổng hợp chi phí và điện theo nhóm/tháng/giai đoạn của một đợt |
| `GET` | `/api/farms/:farmId/expense-summary?groupBy=` | MEMBER/ADMIN | Tổng hợp chi phí và điện của mọi đợt trong vườn |
| `GET` | `/api/farms/activities/suggestions` | MEMBER/ADMIN | Gợi ý tên phân/thuốc và đơn vị |
| `GET` | `/api/farms/cycles/:cycleId/activities?type=&stage=&from=&to=` | MEMBER/ADMIN | Dòng thời gian; chỉ trả hoạt động chưa xóa |
| `POST` | `/api/farms/cycles/:cycleId/activities` | MEMBER/ADMIN | Ghi việc chăm vườn; có thể tạo kèm chi phí |
| `PATCH` | `/api/farms/activities/:activityId` | MEMBER/ADMIN | Sửa hoạt động thuộc tài khoản |
| `DELETE` | `/api/farms/activities/:activityId` | MEMBER/ADMIN | Xóa mềm hoạt động; `deleteExpense: true` mới xóa chi phí liên kết |
| `GET` | `/api/farms/suppliers` | MEMBER/ADMIN | Gợi ý tên đại lý đã dùng |
| `GET` | `/api/farms/debts?farmId=&cycleId=` | MEMBER/ADMIN | Tổng nợ và danh sách nhóm theo đại lý |
| `POST` | `/api/farms/cycles/:cycleId/expenses/:expenseId/payments` | MEMBER/ADMIN | Ghi một lần thanh toán mua chịu |
| `DELETE` | `/api/farms/payments/:paymentId` | MEMBER/ADMIN | Xóa lần thanh toán ghi nhầm |

Xóa vườn hoặc đợt còn dữ liệu con bị từ chối với HTTP `409`; phản hồi kèm số lượng đợt, đêm chong đèn, khoản chi, lần thu hoạch và việc chăm vườn cần xử lý trước. Các khoản chi, đêm và lần thu hoạch bị xóa cứng sau khi người dùng xác nhận trên app.

Hai endpoint `expense-summary` mặc định nhóm theo `category`; `groupBy` nhận `category`, `month` hoặc `stage`. Mỗi nhóm trả `amount`, `percent`, `count`, `paidAmount` và `debtAmount`; `total` được tính từ chính tổng các nhóm. Chi phí mua chịu tính đủ vào `amount`, còn `paidAmount` là tổng các lần trả và `debtAmount` là số còn nợ. Khi nhóm theo giai đoạn, chi phí dựa trên hoạt động chưa xóa qua `expenseId`; khoản không gắn với hoạt động còn hiệu lực được gom vào `Chưa phân giai đoạn`. Tiền điện lấy từ đêm `ACTIVE`, cộng VAT theo cấu hình của đợt, được tính là đã trả và không có nợ; ở cách nhóm theo giai đoạn, tiền điện cũng nằm trong `Chưa phân giai đoạn`. Đêm `CANCELLED` không tính.

Mobile dùng thanh ngang dựng bằng component `View` để không thêm thư viện biểu đồ native; web dùng Recharts cho thanh ngang chồng phần đã trả/còn nợ và tải chart theo lazy chunk.

### Báo cáo Excel/PDF

- Hai endpoint báo cáo yêu cầu JWT và chỉ truy vấn đợt thuộc tài khoản đang đăng nhập.
- Excel có các sheet `Tổng quan`, `Chi phí`, `Công nợ`, `Thu hoạch`, `Nhật ký chăm sóc` và `Đêm chong đèn`; báo cáo PDF tóm tắt số liệu, chi phí theo nhóm, thu hoạch và nợ còn lại.
- Tiền điện chỉ tính từ đêm `ACTIVE`, gồm VAT; các hoạt động chăm sóc đã xóa mềm không xuất hiện. Công nợ dùng cùng hàm tính của API tổng quan.
- Các ô tổng được ghi bằng giá trị đã tính ở backend, không dùng công thức Excel, để số khớp ngay với API và không phụ thuộc ứng dụng mở file.
- PDFKit nhúng Noto Sans để hiển thị tiếng Việt. Font và giấy phép SIL Open Font License 1.1 được lưu trong `assets/fonts/`; file font được đưa vào gói Vercel Function.
- Mỗi tài khoản được xuất tối đa 5 file trong một phút; lượt xuất được ghi vào nhật ký hoạt động. Mobile tải file với JWT rồi mở bảng chia sẻ của hệ điều hành; web tải trực tiếp về máy.

Ví dụ tạo vườn:

```json
{
  "name": "Vườn Thanh Long A",
  "areaM2": 1200,
  "description": "Vườn trồng thanh long ruột đỏ"
}
```

Ví dụ tạo đợt canh tác:

```json
{
  "name": "Đợt 2026",
  "startedAt": "2026-12-16",
  "bulbCount": 100,
  "bulbWattage": 100,
  "hoursPerNight": 8,
  "appliedPricePerKwh": 3000,
  "vatPercent": 8,
  "estimatedYieldKg": 3000
}
```

Ví dụ ghi đêm chong đèn:

```json
{
  "nightDate": "2026-12-16",
  "status": "ACTIVE"
}
```

Ví dụ ghi chi phí:

```json
{
  "category": "FERTILIZER",
  "amount": 2500000,
  "occurredAt": "2026-12-16",
  "description": "Phân bón hữu cơ"
}
```

Ví dụ ghi thu hoạch:

```json
{
  "harvestedAt": "2026-12-16",
  "gradeAKg": 1200,
  "gradeBKg": 800,
  "gradeAPrice": 18000,
  "gradeBPrice": 12000
}
```

Ví dụ đổi trạng thái đêm:

```json
{
  "status": "CANCELLED"
}
```

### Quản trị

| Method | Endpoint | Quyền | Mô tả |
|---|---|---|---|
| `GET` | `/api/admin/users` | `ADMIN` | Danh sách tài khoản |
| `PATCH` | `/api/admin/users/:userId/phone` | `ADMIN` | Gán hoặc gỡ số điện thoại sau khi xác minh |
| `POST` | `/api/admin/users/:userId/reset-password` | `ADMIN` | Sinh mật khẩu tạm, chỉ trả về một lần và ghi audit |
| `GET` | `/api/admin/farms` | `ADMIN` | Toàn bộ vườn |
| `GET` | `/api/admin/summary` | `ADMIN` | Số liệu tổng quan hệ thống |
| `GET` | `/api/admin/rates` | `ADMIN` | Danh sách đơn giá điện và VAT theo đợt canh tác |
| `PATCH` | `/api/admin/cycles/:cycleId/rates` | `ADMIN` | Cập nhật đơn giá điện và VAT của một đợt |
| `GET` | `/api/admin/reconciliation` | `ADMIN` | Đối soát điện, chi phí, thu hoạch và lợi nhuận của từng đợt |
| `GET` | `/api/admin/audit` | `ADMIN` | Nhật ký thao tác thực tế, tối đa 200 bản ghi gần nhất |

## Dữ liệu

Các model chính trong PostgreSQL:

- `User`: tài khoản, email tùy chọn, số điện thoại tùy chọn, mật khẩu, role và phiên bản JWT
- `OtpCode`: mã OTP SMS dạng hash, hạn dùng, số lần thử và trạng thái sử dụng
- `Farm`: vườn và chủ sở hữu
- `FarmCycle`: đợt canh tác và thông số chong đèn
- `ElectricityNight`: từng đêm chong đèn
- `Expense`: chi phí theo nhóm
- `Harvest`: sản lượng và giá thu hoạch
- `FarmActivity`: nhật ký chăm sóc, xóa mềm bằng `deletedAt`, có thể liên kết chi phí

## Build và kiểm tra

```bash
npm test
npm run build
npm start
```

`npm test` chạy kiểm tra TypeScript bằng `tsc --noEmit`.

## Deploy Vercel

`vercel.json` ánh xạ mọi request về `api/index.ts`. Khi deploy, cần cấu hình trên Vercel:

- `DATABASE_URL`
- `JWT_SECRET`
- `JWT_EXPIRES_IN`
- `CORS_ORIGIN`
- `SMS_PROVIDER`
- `OTP_HASH_SECRET`
- `ESMS_API_KEY` (khi dùng eSMS)
- `ESMS_SECRET_KEY` (khi dùng eSMS)
- `ESMS_BRANDNAME` (khi dùng eSMS)

Thực hiện migrate database trước hoặc trong quy trình deploy bằng lệnh Prisma phù hợp môi trường PostgreSQL của bạn.

## Phân quyền

API hiện hỗ trợ hai role:

- `MEMBER`: quản lý dữ liệu thuộc tài khoản của mình.
- `ADMIN`: truy cập các endpoint quản trị hệ thống.
