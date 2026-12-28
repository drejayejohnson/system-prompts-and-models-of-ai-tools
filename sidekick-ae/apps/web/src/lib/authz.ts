import { auth } from "./auth";
import { prisma } from "./prisma";

/** Signed-in user's id, or null. */
export async function currentUserId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

/** The project if `userId` owns it and it is not deleted; otherwise null. */
export function findOwnedProject(projectId: string, userId: string) {
  if (!isUuid(projectId)) return Promise.resolve(null);
  return prisma.project.findFirst({ where: { id: projectId, userId, deletedAt: null } });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
