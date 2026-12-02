import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;

const publishableKey =
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const supabaseAdmin = createClient(
supabaseUrl,
process.env.SUPABASE_SECRET_KEY!,
{
auth: {
autoRefreshToken: false,
persistSession: false,
},
}
);

export async function POST(request: NextRequest) {
try {
// 1. Authenticate the user.

const authorization = request.headers.get("authorization");

if (!authorization?.startsWith("Bearer ")) {
return NextResponse.json(
{ error: "Authentication required." },
{ status: 401 }
);
}

const authClient = createClient(
supabaseUrl,
publishableKey
);

const {
data: { user },
error: authError,
} = await authClient.auth.getUser(
authorization.substring(7)
);

if (authError || !user) {
return NextResponse.json(
{ error: "Invalid session." },
{ status: 401 }
);
}

// 2. Validate request data.

const body = await request.json();

const familyId = Number(body.familyId);
const membershipId = Number(body.membershipId);

if (
!Number.isSafeInteger(familyId) ||
familyId <= 0 ||
!Number.isSafeInteger(membershipId) ||
membershipId <= 0
) {
return NextResponse.json(
{ error: "Invalid family or membership ID." },
{ status: 400 }
);
}

// 3. Find the owner's profile.

const { data: profile, error: profileError } =
await supabaseAdmin
.from("profiles")
.select("id")
.eq("user_id", user.id)
.maybeSingle();

if (profileError || !profile) {
return NextResponse.json(
{ error: "Profile not found." },
{ status: 404 }
);
}

// 4. Verify that the user is an active owner or admin.

const { data: owner, error: ownerError } =
await supabaseAdmin
.from("family_members")
.select("id, role")
.eq("family_id", familyId)
.eq("profile_id", profile.id)
.eq("status", "active")
.eq("is_active", true)
.maybeSingle();

if (ownerError || !owner) {
return NextResponse.json(
{ error: "You do not have access to this family." },
{ status: 403 }
);
}

if (!["owner", "admin"].includes(owner.role)) {
return NextResponse.json(
{ error: "Only owners and admins can approve requests." },
{ status: 403 }
);
}

// 5. Find the pending membership request.

const { data: member, error: memberError } =
await supabaseAdmin
.from("family_members")
.select("id, family_id, profile_id, relative_id, status")
.eq("id", membershipId)
.eq("family_id", familyId)
.eq("status", "pending")
.maybeSingle();

if (memberError || !member) {
return NextResponse.json(
{ error: "Pending membership request not found." },
{ status: 404 }
);
}

// 6. Verify the family-tree relative.

if (member.relative_id !== null) {
const { data: relative, error: relativeError } =
await supabaseAdmin
.from("family_relatives")
.select("id, profile_id")
.eq("id", member.relative_id)
.eq("family_id", familyId)
.maybeSingle();

if (relativeError || !relative) {
return NextResponse.json(
{ error: "Family-tree record not found." },
{ status: 404 }
);
}

if (
relative.profile_id !== null &&
relative.profile_id !== member.profile_id
) {
return NextResponse.json(
{
error:
"This family-tree person is linked to another account.",
},
{ status: 409 }
);
}

// Link the existing family-tree person to the account.

if (relative.profile_id === null) {
const { error: linkError } =
await supabaseAdmin
.from("family_relatives")
.update({
profile_id: member.profile_id,
})
.eq("id", member.relative_id)
.eq("family_id", familyId)
.is("profile_id", null);

if (linkError) {
console.error("Relative linking error:", linkError);

return NextResponse.json(
{ error: "Could not link the family-tree record." },
{ status: 500 }
);
}
}
}

// 7. Activate the membership.

const { data: approvedMember, error: approvalError } =
await supabaseAdmin
.from("family_members")
.update({
status: "active",
is_active: true,
joined_at: new Date().toISOString(),
})
.eq("id", membershipId)
.eq("family_id", familyId)
.eq("status", "pending")
.select("id, profile_id, relative_id, status, is_active")
.maybeSingle();

if (approvalError || !approvedMember) {
console.error("Membership approval error:", approvalError);

return NextResponse.json(
{ error: "Could not approve this membership request." },
{ status: 500 }
);
}

// 8. Return success.

return NextResponse.json({
success: true,
status: "active",
member: approvedMember,
message: "Family membership approved successfully.",
});

} catch (error) {
console.error("Approval API error:", error);

return NextResponse.json(
{
error:
error instanceof Error
? error.message
: "Something went wrong while approving membership.",
},
{ status: 500 }
);
}
}
