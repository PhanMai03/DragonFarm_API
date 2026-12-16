export interface SmsProvider {
  sendOtp(phone: string, code: string): Promise<void>;
}

export class ConsoleSmsProvider implements SmsProvider {
  async sendOtp(phone: string, code: string) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("ConsoleSmsProvider không được dùng trong production.");
    }
    console.info(`[DragonFarm OTP dev] ${phone}: ${code}`);
  }
}

export class EsmsSmsProvider implements SmsProvider {
  constructor(
    private readonly apiKey: string,
    private readonly secretKey: string,
    private readonly brandName: string,
  ) {}

  async sendOtp(phone: string, code: string) {
    const response = await fetch("https://rest.esms.vn/MainService.svc/json/SendMultipleMessage_V4_post_json/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Phone: phone,
        Content: `Ma xac nhan DragonFarm cua ban la ${code}. Ma co hieu luc trong 10 phut.`,
        ApiKey: this.apiKey,
        SecretKey: this.secretKey,
        IsUnicode: 0,
        Brandname: this.brandName,
        SmsType: 2,
      }),
    });
    if (!response.ok) throw new Error(`eSMS trả về HTTP ${response.status}.`);
    const result = await response.json() as { CodeResult?: string; CodeResponse?: string; ErrorMessage?: string };
    if ((result.CodeResult ?? result.CodeResponse) !== "100") {
      throw new Error(`eSMS không gửi được OTP: ${result.ErrorMessage ?? "mã phản hồi không thành công."}`);
    }
  }
}

export function createSmsProvider(): SmsProvider {
  const provider = process.env.SMS_PROVIDER ?? "console";
  if (provider === "console") {
    if (process.env.NODE_ENV === "production") {
      throw new Error("ConsoleSmsProvider không được dùng trong production; hãy cấu hình SMS_PROVIDER=esms.");
    }
    return new ConsoleSmsProvider();
  }
  if (provider === "esms") {
    const apiKey = process.env.ESMS_API_KEY;
    const secretKey = process.env.ESMS_SECRET_KEY;
    const brandName = process.env.ESMS_BRANDNAME;
    if (!apiKey || !secretKey || !brandName) {
      throw new Error("Cần cấu hình ESMS_API_KEY, ESMS_SECRET_KEY và ESMS_BRANDNAME.");
    }
    return new EsmsSmsProvider(apiKey, secretKey, brandName);
  }
  throw new Error(`SMS_PROVIDER không được hỗ trợ: ${provider}.`);
}

export const smsProvider = createSmsProvider();
