import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { ActionForm } from "@/components/cs/ActionForm";
import { Badge, Card, Input, Select } from "@/components/ui";
import { getDb } from "@/db";
import { staffUsers } from "@/db/schema";
import { requireStaffPage } from "@/lib/auth";
import { addStaffAction, resetStaffPasswordAction, toggleStaffAction } from "../../actions";

export const metadata: Metadata = { title: "Team" };
export const dynamic = "force-dynamic";

export default async function StaffPage() {
  const me = await requireStaffPage("ADMIN");
  const team = await getDb().select().from(staffUsers).orderBy(asc(staffUsers.name));
  return (
    <>
      <h1 className="text-2xl font-bold">Team</h1>
      <div className="flex flex-wrap items-start gap-5">
        <Card className="min-w-0 flex-[2_1_480px] overflow-x-auto p-0">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="text-left text-xs font-bold uppercase tracking-wide text-gray-500">
                {["Name", "Role", "Last sign-in", ""].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {team.map((u) => (
                <tr key={u.id} className="border-t border-gray-100 align-top">
                  <td className="px-4 py-3">
                    <p className="font-semibold">{u.name} {!u.active && <Badge tone="danger">disabled</Badge>}</p>
                    <p className="text-xs text-gray-600">{u.email}</p>
                  </td>
                  <td className="px-4 py-3">{u.role}</td>
                  <td className="px-4 py-3 text-xs text-gray-600">{u.lastLoginAt?.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) ?? "never"}</td>
                  <td className="px-4 py-3">
                    {u.id !== me.staffId && (
                      <div className="flex flex-col gap-2">
                        <ActionForm action={toggleStaffAction} hidden={{ staffId: u.id }} submit={u.active ? "Disable" : "Enable"} variant={u.active ? "danger" : "secondary"} />
                        <details>
                          <summary className="cursor-pointer text-xs font-semibold text-brand">Reset password</summary>
                          <ActionForm action={resetStaffPasswordAction} hidden={{ staffId: u.id }} submit="Set password" variant="secondary">
                            <Input name="password" type="text" aria-label="New password" minLength={10} required />
                          </ActionForm>
                        </details>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card className="flex min-w-0 flex-[1_1_280px] flex-col gap-3">
          <h2 className="font-semibold">Add a team member</h2>
          <ActionForm action={addStaffAction} submit="Add" size="md">
            <label className="text-sm font-semibold" htmlFor="name">Name</label>
            <Input id="name" name="name" required />
            <label className="text-sm font-semibold" htmlFor="email">Work email</label>
            <Input id="email" name="email" type="email" required />
            <label className="text-sm font-semibold" htmlFor="role">Role</label>
            <Select id="role" name="role" defaultValue="CS">
              <option value="CS">CS</option>
              <option value="ADMIN">Admin</option>
            </Select>
            <label className="text-sm font-semibold" htmlFor="password">Temporary password</label>
            <Input id="password" name="password" type="text" minLength={10} required />
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
