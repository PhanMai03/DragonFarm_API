import "dotenv/config";
import { app } from "../api/index";

const port = Number(process.env.PORT ?? 3000);

app.listen(port, () => {
  console.log(`DragonFarm API đang chạy tại http://localhost:${port}`);
});
