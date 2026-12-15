import "dotenv/config";
import express from "express";
import cors from "cors";
import authRoutes from "../src/routes/auth";
import farmRoutes from "../src/routes/farm";
import adminRoutes from "../src/routes/admin";

const app = express();

app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") ?? true }));
app.use(express.json());

app.get("/", (_req, res) => res.json({ name: "dragonfarm-api", status: "ok" }));
app.use("/api/auth", authRoutes);
app.use("/api/farms", farmRoutes);
app.use("/api/admin", adminRoutes);

app.use((_req, res) => res.status(404).json({ message: "Không tìm thấy endpoint." }));
app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(error);
  res.status(500).json({ message: "Lỗi máy chủ." });
});

export { app };
export default app;
