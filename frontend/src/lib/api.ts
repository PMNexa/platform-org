import axios from "axios";
import type { AxiosRequestConfig } from "axios";
import { translate, withRetry } from "platform-core";
import roleMessages from "../screens/roles.messages";
import messages from "./api.messages";

/**
 * No token store of its own - the host passes the session's access token
 * in. Paths are where a host mounts `platform_org.urls` (`api/v1/`).
 */
export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? "";
const API = "/api/v1";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function apiRequest<T>(path: string, accessToken: string, config?: AxiosRequestConfig): Promise<T> {
  const url = `${API_BASE_URL}${API}${path}`;
  try {
    // 503 (and 502/504 for GET) while the backend restarts on a deploy: send again.
    const response = await withRetry(
      () =>
        axios.request<T>({
          url,
          ...config,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}`, ...config?.headers },
        }),
      config?.method ?? "GET",
    );
    return (response.status === 204 ? undefined : response.data) as T;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    if (!error.response) throw new ApiError(error.message || translate(messages, "networkFailed"), 0);
    const { status, data } = error.response;
    const body = data as { message?: unknown; field_errors?: Record<string, string[]> } | null;
    const message = body?.field_errors
      ? Object.values(body.field_errors).flat().join(" ")
      : typeof body?.message === "string"
        ? body.message
        : status === 502 || status === 503 || status === 504
          ? translate(messages, "unavailable")
          : translate(messages, "requestFailed", { url, status });
    throw new ApiError(message, status);
  }
}

export type OrgRole = "owner" | "admin" | "member";
/** Roles an invitation can carry - ownership is handed over on the members list. */
export type InvitationRole = Exclude<OrgRole, "owner">;

/**
 * Role names, each in the UI language at the time it's read. Inside a
 * component prefer `useT(roles.messages)` (re-renders on a switch).
 */
function roleLabels<R extends string>(roles: readonly R[]): Record<R, string> {
  return Object.defineProperties(
    {} as Record<R, string>,
    Object.fromEntries(roles.map((role) => [role, { get: () => translate(roleMessages, role as "owner"), enumerable: true }])),
  );
}

export const ROLE_LABELS: Record<OrgRole, string> = roleLabels<OrgRole>(["owner", "admin", "member"]);

export function canManage(role: OrgRole | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export interface OrgSummary {
  id: string;
  name: string;
  my_role: OrgRole | null;
}

export interface Member {
  id: string;
  user_id: string;
  name: string | null;
  email: string | null;
  role: OrgRole;
  joined_at: string;
  /** The signed-in user's own row. */
  is_me: boolean;
}

export interface Invitation {
  id: string;
  email: string;
  role: InvitationRole;
  token: string;
  status: "pending" | "accepted" | "declined";
  expires_at: string;
}

/** An invitation as its addressee sees it. */
export interface ReceivedInvitation extends Omit<Invitation, "status"> {
  status: Invitation["status"];
  expired: boolean;
  org: { id: string; name: string };
  invited_by: { id: string; name: string | null; email: string | null };
  /** Only on the by-token read: whether it's addressed to the signed-in account. */
  for_me?: boolean;
  already_member?: boolean;
}

interface Page<T> {
  items: T[];
}

const ALL = { page_size: 100 };

export function getOrg(accessToken: string, orgId: string): Promise<OrgSummary> {
  return apiRequest<OrgSummary>(`/orgs/${orgId}`, accessToken);
}

export async function listMembers(accessToken: string, orgId: string): Promise<Member[]> {
  const body = await apiRequest<Page<Member>>("/org-members", accessToken, { params: { "filter{org}": orgId, ...ALL } });
  return body.items;
}

export function changeRole(accessToken: string, memberId: string, role: OrgRole): Promise<Member> {
  return apiRequest<Member>(`/org-members/${memberId}`, accessToken, { method: "PATCH", data: { role } });
}

export function removeMember(accessToken: string, memberId: string): Promise<void> {
  return apiRequest<void>(`/org-members/${memberId}`, accessToken, { method: "DELETE" });
}

export async function listPendingInvitations(accessToken: string, orgId: string): Promise<Invitation[]> {
  const body = await apiRequest<Page<Invitation>>("/org-invitations", accessToken, {
    params: { "filter{org}": orgId, "filter{status}": "pending", ...ALL },
  });
  return body.items;
}

export function createInvitation(
  accessToken: string,
  input: { org: string; email: string; role: InvitationRole },
): Promise<Invitation> {
  return apiRequest<Invitation>("/org-invitations", accessToken, { method: "POST", data: input });
}

export function revokeInvitation(accessToken: string, invitationId: string): Promise<void> {
  return apiRequest<void>(`/org-invitations/${invitationId}`, accessToken, { method: "DELETE" });
}

export async function listReceivedInvitations(accessToken: string): Promise<ReceivedInvitation[]> {
  const body = await apiRequest<Page<ReceivedInvitation>>("/org-invitations/received", accessToken);
  return body.items;
}

export function getInvitation(accessToken: string, token: string): Promise<ReceivedInvitation> {
  return apiRequest<ReceivedInvitation>(`/org-invitations/token/${encodeURIComponent(token)}`, accessToken);
}

/** What anyone holding an invitation link may know - no sign-in needed. */
export interface PublicInvitation {
  email: string;
  role: InvitationRole;
  open: boolean;
  org: { name: string };
  invited_by: { name: string | null };
  /** Whether the invited email has an account; `null` = unknown (or the invitation is closed). */
  has_account: boolean | null;
  /** The host's signup page, if it told the backend (`PLATFORM_ORG_SIGNUP_PAGE`). */
  signup_page: string | null;
}

export async function getPublicInvitation(token: string): Promise<PublicInvitation> {
  const url = `${API_BASE_URL}${API}/org-invitations/token/${encodeURIComponent(token)}/public`;
  try {
    return (await withRetry(() => axios.get<PublicInvitation>(url), "GET")).data;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) throw new ApiError(translate(messages, "invitationInvalid"), 404);
    if (axios.isAxiosError(error) && error.response && [502, 503, 504].includes(error.response.status))
      throw new ApiError(translate(messages, "unavailable"), error.response.status);
    throw error;
  }
}

export function acceptInvitation(accessToken: string, token: string): Promise<{ org: { id: string; name: string } }> {
  return apiRequest(`/org-invitations/token/${encodeURIComponent(token)}/accept`, accessToken, { method: "POST" });
}

export function declineInvitation(accessToken: string, token: string): Promise<void> {
  return apiRequest<void>(`/org-invitations/token/${encodeURIComponent(token)}/decline`, accessToken, { method: "POST" });
}

export function errorMessage(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

export type TeamRole = "lead" | "member";

export const TEAM_ROLES: readonly TeamRole[] = ["lead", "member"];

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = roleLabels<TeamRole>(TEAM_ROLES);

export interface Team {
  id: string;
  name: string;
  org: string;
  parent: string | null;
}

export interface TeamMember {
  id: string;
  team: string;
  user_id: string;
  name: string | null;
  email: string | null;
  role: TeamRole;
  is_me: boolean;
  /** Someone with no account yet - the team's lead checks in for them; link them to an account later. */
  placeholder: boolean;
}

export function getTeam(accessToken: string, teamId: string): Promise<Team> {
  return apiRequest<Team>(`/teams/${teamId}`, accessToken);
}

export async function listTeamMembers(accessToken: string, teamId: string): Promise<TeamMember[]> {
  const body = await apiRequest<Page<TeamMember>>("/team-members", accessToken, { params: { "filter{team}": teamId, ...ALL } });
  return body.items;
}

/** `user_id` = an org member or an existing placeholder; or `placeholder_name` (+ email) adds someone with no account. */
export function addTeamMember(
  accessToken: string,
  input: { team: string; role: TeamRole } & (
    | { user_id: string }
    | { placeholder_name: string; placeholder_email?: string }
  ),
): Promise<TeamMember> {
  return apiRequest<TeamMember>("/team-members", accessToken, { method: "POST", data: input });
}

export function changeTeamRole(accessToken: string, membershipId: string, role: TeamRole): Promise<TeamMember> {
  return apiRequest<TeamMember>(`/team-members/${membershipId}`, accessToken, { method: "PATCH", data: { role } });
}

/** Rename a placeholder, or set the email an invitation will link them by (every team they're in). */
export function updatePlaceholder(
  accessToken: string,
  membershipId: string,
  input: { placeholder_name?: string; placeholder_email?: string },
): Promise<TeamMember> {
  return apiRequest<TeamMember>(`/team-members/${membershipId}`, accessToken, { method: "PATCH", data: input });
}

/** A placeholder becomes an org member's account: their team places and goals move to them. */
export function convertPlaceholder(accessToken: string, membershipId: string, userId: string): Promise<void> {
  return apiRequest<void>(`/team-members/${membershipId}/convert`, accessToken, { method: "POST", data: { user_id: userId } });
}

export function removeTeamMember(accessToken: string, membershipId: string): Promise<void> {
  return apiRequest<void>(`/team-members/${membershipId}`, accessToken, { method: "DELETE" });
}

/** Every page of a list (the API returns at most 100 rows a page). */
async function listAll<T>(path: string, accessToken: string, params: Record<string, string> = {}): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const body = await apiRequest<Page<T> & { total: number }>(path, accessToken, { params: { ...params, ...ALL, page } });
    rows.push(...body.items);
    if (!body.items.length || rows.length >= body.total) return rows;
  }
}

export interface TeamWithPosition extends Team {
  position: number;
}

export function listMyOrgs(accessToken: string): Promise<OrgSummary[]> {
  return listAll<OrgSummary>("/orgs", accessToken, { sort: "name" });
}

export function listOrgTeams(accessToken: string, orgId: string): Promise<TeamWithPosition[]> {
  return listAll<TeamWithPosition>("/teams", accessToken, { "filter{org}": orgId });
}

/** Team memberships of the given teams (the API lists every team of the caller's orgs). */
export async function listMembershipsOf(accessToken: string, teamIds: string[]): Promise<TeamMember[]> {
  if (!teamIds.length) return [];
  const wanted = new Set(teamIds);
  return (await listAll<TeamMember>("/team-members", accessToken)).filter((m) => wanted.has(m.team));
}

export function createTeam(accessToken: string, input: { org: string; name: string; parent: string | null }): Promise<Team> {
  return apiRequest<Team>("/teams", accessToken, { method: "POST", data: input });
}

export function updateTeam(accessToken: string, teamId: string, input: { name?: string; parent?: string | null }): Promise<Team> {
  return apiRequest<Team>(`/teams/${teamId}`, accessToken, { method: "PATCH", data: input });
}

/** Sub-teams move up to the deleted team's parent; goals filed under it move there too, or are archived. */
export function deleteTeam(accessToken: string, teamId: string, instances: "move" | "archive"): Promise<void> {
  return apiRequest<void>(`/teams/${teamId}`, accessToken, { method: "DELETE", params: { instances } });
}
