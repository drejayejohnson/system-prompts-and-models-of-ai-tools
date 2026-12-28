import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { isUniqueViolation } from "@/lib/jobs";
import { badRequest, json, readJson } from "@/lib/http";

const schema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(200),
  name: z.string().min(1).max(100).optional(),
});

export async function POST(req: Request) {
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error.flatten());
  try {
    const user = await prisma.user.create({
      data: {
        email: parsed.data.email.toLowerCase(),
        name: parsed.data.name,
        passwordHash: await hashPassword(parsed.data.password),
      },
      select: { id: true, email: true, name: true },
    });
    return json(user, 201);
  } catch (err) {
    if (isUniqueViolation(err)) return json({ error: "An account with this email already exists" }, 409);
    throw err;
  }
}
