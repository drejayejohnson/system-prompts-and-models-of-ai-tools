import type {
  GHLContact,
  GHLOpportunity,
  GHLPipeline,
} from "@/types";

const GHL_BASE = "https://services.leadconnectorhq.com";

function ghlHeaders() {
  return {
    Authorization: `Bearer ${process.env.GHL_API_KEY}`,
    "Content-Type": "application/json",
    Version: "2021-07-28",
  };
}

async function ghlFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${GHL_BASE}${path}`, {
    ...init,
    headers: { ...ghlHeaders(), ...(init?.headers ?? {}) },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GHL API error ${res.status}: ${text}`);
  }

  return res.json() as Promise<T>;
}

export function ghlConfigured(): boolean {
  return !!process.env.GHL_API_KEY && !!process.env.GHL_LOCATION_ID;
}

function locationId(): string {
  const id = process.env.GHL_LOCATION_ID;
  if (!id) throw new Error("GHL_LOCATION_ID is not configured");
  return id;
}

// ─── Contacts ────────────────────────────────────────────────────
// POST /contacts/search: free-text match on name, email, phone and other
// fields marked searchable in the sub-account.
export async function searchContacts(query: string, limit = 20): Promise<GHLContact[]> {
  const data = await ghlFetch<{ contacts: Array<Record<string, unknown>> }>(
    "/contacts/search",
    {
      method: "POST",
      body: JSON.stringify({
        locationId: locationId(),
        pageLimit: limit,
        query: query.slice(0, 75),
      }),
    }
  );

  return (data.contacts ?? []).map((c) => ({
    id: String(c.id),
    firstName: (c.firstName as string) ?? "",
    lastName: (c.lastName as string) ?? "",
    email: (c.email as string) ?? "",
    phone: (c.phone as string) ?? "",
    tags: (c.tags as string[]) ?? [],
    companyName: (c.companyName as string) ?? undefined,
  }));
}

export async function getContact(contactId: string): Promise<GHLContact> {
  const data = await ghlFetch<{ contact: GHLContact }>(`/contacts/${encodeURIComponent(contactId)}`);
  return data.contact;
}

// ─── Pipelines & Opportunities ───────────────────────────────────────
export async function getPipelines(): Promise<GHLPipeline[]> {
  const data = await ghlFetch<{ pipelines: GHLPipeline[] }>(
    `/opportunities/pipelines?locationId=${locationId()}`
  );
  return data.pipelines ?? [];
}

interface RawOpportunity {
  id: string;
  name: string;
  contactId: string;
  contact?: { name?: string | null; companyName?: string | null; email?: string | null };
  pipelineId: string;
  pipelineStageId: string;
  monetaryValue?: number;
  status: GHLOpportunity["status"];
  assignedTo?: string | null;
  createdAt: string;
  updatedAt: string;
}

const OPP_PAGE_SIZE = 100;
const OPP_MAX_PAGES = 10;

// POST /opportunities/search. The API returns stage and contact as IDs and a
// nested contact object, so stage and contact names are filled in here.
export async function getOpportunities(
  pipelineId?: string,
  pipelines?: GHLPipeline[]
): Promise<GHLOpportunity[]> {
  const all: RawOpportunity[] = [];
  for (let page = 1; page <= OPP_MAX_PAGES; page++) {
    const data = await ghlFetch<{ opportunities: RawOpportunity[]; total?: number }>(
      "/opportunities/search",
      {
        method: "POST",
        body: JSON.stringify({
          locationId: locationId(),
          limit: OPP_PAGE_SIZE,
          page,
          ...(pipelineId && {
            filters: [{ field: "pipeline_id", operator: "eq", value: pipelineId }],
          }),
        }),
      }
    );
    const batch = data.opportunities ?? [];
    all.push(...batch);
    if (batch.length < OPP_PAGE_SIZE || all.length >= (data.total ?? Infinity)) break;
  }

  const stageNames = new Map<string, string>();
  for (const p of pipelines ?? (await getPipelines())) {
    for (const st of p.stages ?? []) stageNames.set(st.id, st.name);
  }

  return all.map((o) => ({
    id: o.id,
    name: o.name,
    contactId: o.contactId,
    contactName: o.contact?.name ?? o.contact?.companyName ?? o.contact?.email ?? "",
    pipelineId: o.pipelineId,
    pipelineStageId: o.pipelineStageId,
    stageName: stageNames.get(o.pipelineStageId) ?? "Unknown",
    monetaryValue: o.monetaryValue,
    status: o.status,
    assignedTo: o.assignedTo ?? undefined,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  }));
}

export async function updateOpportunityStage(
  opportunityId: string,
  stageId: string
): Promise<GHLOpportunity> {
  const data = await ghlFetch<{ opportunity: GHLOpportunity }>(
    `/opportunities/${encodeURIComponent(opportunityId)}`,
    {
      method: "PUT",
      body: JSON.stringify({ pipelineStageId: stageId }),
    }
  );
  return data.opportunity;
}

// ─── Tasks ──────────────────────────────────────────────────────
// POST /contacts/{contactId}/tasks. GHL requires title, dueDate and completed;
// the description field is called "body".
export async function createTask(params: {
  title: string;
  contactId: string;
  dueDate?: string;
  description?: string;
}): Promise<{ id: string }> {
  const due = params.dueDate ? new Date(params.dueDate) : new Date(Date.now() + 24 * 3600 * 1000);
  if (Number.isNaN(due.getTime())) throw new Error("dueDate is not a valid date");

  const data = await ghlFetch<{ task: { id: string } }>(
    `/contacts/${encodeURIComponent(params.contactId)}/tasks`,
    {
      method: "POST",
      body: JSON.stringify({
        title: params.title,
        body: params.description,
        dueDate: due.toISOString(),
        completed: false,
      }),
    }
  );
  return { id: data.task.id };
}
