import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;

const publishableKey =
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const secretKey = process.env.SUPABASE_SECRET_KEY!;

const supabaseAdmin = createClient(
supabaseUrl,
secretKey,
{
auth: {
autoRefreshToken: false,
persistSession: false,
},
}
);

export async function POST(request: NextRequest) {
let newlyLinkedRelativeId: number | null = null;
let requestingProfileId: number | null = null;
let membershipId: number | null = null;
let membershipFamilyId: number | null = null;

try {
// 1. Validate environment variables.

if (!supabaseUrl || !publishableKey || !secretKey) {
throw new Error(
"Supabase environment variables are missing."
);
}

// 2. Authenticate user.

const authorization =
request.headers.get("authorization");

if (!authorization?.startsWith("Bearer ")) {
return NextResponse.json(
{
success: false,
error: "Please log in first.",
},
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
{
success: false,
error: "Your session is invalid.",
},
{ status: 401 }
);
}

// 3. Validate request body.

const body = await request.json();

const parsedMembershipId = Number(
body.membershipId
);

const action = body.action;

if (
!Number.isSafeInteger(parsedMembershipId) ||
parsedMembershipId <= 0 ||
!["approve", "reject"].includes(action)
) {
return NextResponse.json(
{
success: false,
error: "Invalid approval request.",
},
{ status: 400 }
);
}

membershipId = parsedMembershipId;

// 4. Find the current user's profile.

const {
data: ownerProfile,
error: profileError,
} = await supabaseAdmin
.from("profiles")
.select("id")
.eq("user_id", user.id)
.maybeSingle();

if (profileError) throw profileError;

if (!ownerProfile) {
return NextResponse.json(
{
success: false,
error: "Your profile could not be found.",
},
{ status: 404 }
);
}

// 5. Find membership request.

const {
data: membership,
error: membershipError,
} = await supabaseAdmin
.from("family_members")
.select(
"id, family_id, profile_id, relative_id, role, status, is_active"
)
.eq("id", membershipId)
.maybeSingle();

if (membershipError) throw membershipError;

if (!membership) {
return NextResponse.json(
{
success: false,
error: "Membership request not found.",
},
{ status: 404 }
);
}

membershipFamilyId = membership.family_id;
requestingProfileId = membership.profile_id;

// 6. Verify request is still pending.

if (
membership.status !== "pending" ||
membership.is_active === true
) {
return NextResponse.json(
{
success: false,
error:
"This membership request has already been processed.",
},
{ status: 409 }
);
}

if (!membership.profile_id) {
return NextResponse.json(
{
success: false,
error:
"This request is not linked to a registered account.",
},
{ status: 400 }
);
}

if (membership.profile_id === ownerProfile.id) {
return NextResponse.json(
{
success: false,
error: "You cannot process your own request.",
},
{ status: 403 }
);
}

// 7. Verify owner/admin permissions.

const {
data: manager,
error: managerError,
} = await supabaseAdmin
.from("family_members")
.select("id, role")
.eq("family_id", membership.family_id)
.eq("profile_id", ownerProfile.id)
.in("role", ["owner", "admin"])
.eq("status", "active")
.eq("is_active", true)
.limit(1)
.maybeSingle();

if (managerError) throw managerError;

if (!manager) {
return NextResponse.json(
{
success: false,
error:
"Only active family owners and admins can process membership requests.",
},
{ status: 403 }
);
}

// 8. Find requesting user's profile.

const {
data: requestingProfile,
error: requestingProfileError,
} = await supabaseAdmin
.from("profiles")
.select("id, user_id")
.eq("id", membership.profile_id)
.maybeSingle();

if (requestingProfileError) {
throw requestingProfileError;
}

if (!requestingProfile) {
return NextResponse.json(
{
success: false,
error: "The requesting profile was not found.",
},
{ status: 404 }
);
}

// =========================================
// 9. REJECT MEMBERSHIP REQUEST
// =========================================

if (action === "reject") {
const {
data: rejectedMembership,
error: rejectError,
} = await supabaseAdmin
.from("family_members")
.update({
status: "rejected",
is_active: false,
})
.eq("id", membership.id)
.eq("status", "pending")
.select("id")
.maybeSingle();

if (rejectError) throw rejectError;

if (!rejectedMembership) {
return NextResponse.json(
{
success: false,
error:
"This request has already been processed. Refresh and try again.",
},
{ status: 409 }
);
}

// Notify applicant.

const { error: notificationError } =
await supabaseAdmin
.from("notifications")
.insert({
user_id: requestingProfile.user_id,
actor_user_id: user.id,
family_id: membership.family_id,
type: "family_join_rejected",
title: "Family request declined",
message:
"Your request to join the family was declined.",
link: "/dashboard",
is_read: false,
metadata: {
membership_id: membership.id,
family_id: membership.family_id,
},
});

if (notificationError) {
console.error(
"Rejection notification error:",
notificationError
);
}

return NextResponse.json({
success: true,
status: "rejected",
membershipId: membership.id,
message:
"The membership request has been rejected.",
});
}

// =========================================
// 10. APPROVE MEMBERSHIP REQUEST
// =========================================

// Check for another active membership
// belonging to this account in this family.

const {
data: existingActiveMembership,
error: existingMembershipError,
} = await supabaseAdmin
.from("family_members")
.select("id")
.eq("family_id", membership.family_id)
.eq("profile_id", membership.profile_id)
.eq("status", "active")
.eq("is_active", true)
.neq("id", membership.id)
.limit(1)
.maybeSingle();

if (existingMembershipError) {
throw existingMembershipError;
}

if (existingActiveMembership) {
return NextResponse.json(
{
success: false,
error:
"This account is already an active member of this family.",
},
{ status: 409 }
);
}

// 11. Verify and link existing family-tree relative.

if (membership.relative_id) {
const {
data: relative,
error: relativeError,
} = await supabaseAdmin
.from("family_relatives")
.select(
"id, family_id, profile_id, full_name"
)
.eq("id", membership.relative_id)
.eq("family_id", membership.family_id)
.maybeSingle();

if (relativeError) throw relativeError;

if (!relative) {
return NextResponse.json(
{
success: false,
error:
"The linked family-tree person could not be found.",
},
{ status: 404 }
);
}

// Prevent another account from claiming this relative.

if (
relative.profile_id &&
relative.profile_id !== membership.profile_id
) {
return NextResponse.json(
{
success: false,
error:
"This family-tree person is already linked to another account.",
},
{ status: 409 }
);
}

// Link the existing relative to the applicant.

if (!relative.profile_id) {
const {
data: linkedRelative,
error: linkError,
} = await supabaseAdmin
.from("family_relatives")
.update({
profile_id: membership.profile_id,
})
.eq("id", relative.id)
.eq("family_id", membership.family_id)
.is("profile_id", null)
.select("id")
.maybeSingle();

if (linkError) throw linkError;

if (!linkedRelative) {
return NextResponse.json(
{
success: false,
error:
"This family-tree person was just linked to another account. Refresh and try again.",
},
{ status: 409 }
);
}

newlyLinkedRelativeId = relative.id;
}
}

// 12. Activate membership.

const {
data: approvedMembership,
error: approveError,
} = await supabaseAdmin
.from("family_members")
.update({
status: "active",
is_active: true,
joined_at: new Date().toISOString(),
})
.eq("id", membership.id)
.eq("status", "pending")
.select("id")
.maybeSingle();

if (approveError) throw approveError;

if (!approvedMembership) {
// Undo newly created relative link.

if (newlyLinkedRelativeId !== null) {
await supabaseAdmin
.from("family_relatives")
.update({
profile_id: null,
})
.eq("id", newlyLinkedRelativeId)
.eq("profile_id", membership.profile_id);

newlyLinkedRelativeId = null;
}

return NextResponse.json(
{
success: false,
error:
"The request could not be approved. It may have already been processed.",
},
{ status: 409 }
);
}

// Approval succeeded. Do not roll back the link
// because a notification failure must not undo approval.

newlyLinkedRelativeId = null;

// 13. Notify applicant.

const {
error: notificationError,
} = await supabaseAdmin
.from("notifications")
.insert({
user_id: requestingProfile.user_id,
actor_user_id: user.id,
family_id: membership.family_id,
type: "family_join_approved",
title: "Family membership approved",
message:
"Your request has been approved. You are now a family member.",
link: "/dashboard/family-home",
is_read: false,
metadata: {
membership_id: membership.id,
family_id: membership.family_id,
},
});

if (notificationError) {
console.error(
"Approval notification error:",
notificationError
);
}

// 14. Success response.

return NextResponse.json(
{
success: true,
status: "active",
membershipId: membership.id,
familyId: membership.family_id,
relativeId: membership.relative_id,
message:
"The family membership has been approved successfully.",
},
{
status: 200,
headers: {
"Cache-Control": "no-store",
},
}
);

} catch (error) {
console.error(
"Family membership approval error:",
error
);

// Roll back an uncommitted relative link
// if an unexpected error occurs.

if (
newlyLinkedRelativeId !== null &&
requestingProfileId !== null &&
membershipId !== null
) {
const { data: currentMembership } =
await supabaseAdmin
.from("family_members")
.select("status")
.eq("id", membershipId)
.maybeSingle();

if (currentMembership?.status !== "active") {
await supabaseAdmin
.from("family_relatives")
.update({
profile_id: null,
})
.eq("id", newlyLinkedRelativeId)
.eq("family_id", membershipFamilyId!)
.eq("profile_id", requestingProfileId);
}
}

return NextResponse.json(
{
success: false,
error:
error instanceof Error
? error.message
: "Unable to process the membership request.",
},
{ status: 500 }
);
}
}
