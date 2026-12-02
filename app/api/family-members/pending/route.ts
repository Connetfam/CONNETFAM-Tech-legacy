import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
try {
// 1. Verify authentication
const authorization = request.headers.get("authorization");

if (!authorization?.startsWith("Bearer ")) {
return NextResponse.json(
{
success: false,
error: "Please log in.",
},
{ status: 401 }
);
}

// 2. Check environment variables
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

const publishableKey =
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const secretKey = process.env.SUPABASE_SECRET_KEY;

if (!supabaseUrl || !publishableKey || !secretKey) {
throw new Error(
"Supabase environment variables are missing."
);
}

// 3. Authenticate user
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
error: "Invalid or expired session.",
},
{ status: 401 }
);
}

// 4. Create admin client
const admin = createClient(
supabaseUrl,
secretKey,
{
auth: {
autoRefreshToken: false,
persistSession: false,
},
}
);

// 5. Find current user's profile
const { data: profile, error: profileError } =
await admin
.from("profiles")
.select("id")
.eq("user_id", user.id)
.maybeSingle();

if (profileError) {
throw profileError;
}

if (!profile) {
return NextResponse.json(
{
success: false,
error: "Your profile could not be found.",
},
{ status: 404 }
);
}

// 6. Validate family ID
const familyId = Number(
request.nextUrl.searchParams.get("familyId")
);

if (
!Number.isSafeInteger(familyId) ||
familyId <= 0
) {
return NextResponse.json(
{
success: false,
error: "Invalid family ID.",
},
{ status: 400 }
);
}

// 7. Verify owner/admin permissions
const { data: manager, error: managerError } =
await admin
.from("family_members")
.select("id, role")
.eq("family_id", familyId)
.eq("profile_id", profile.id)
.in("role", ["owner", "admin"])
.eq("status", "active")
.eq("is_active", true)
.limit(1)
.maybeSingle();

if (managerError) {
throw managerError;
}

if (!manager) {
return NextResponse.json(
{
success: false,
error:
"Only active family owners and admins can view pending requests.",
},
{ status: 403 }
);
}

// 8. Retrieve ALL pending membership requests.
// Do not filter by is_active because older records
// may contain NULL instead of false.

const {
data: requests,
error: requestsError,
} = await admin
.from("family_members")
.select(
`
id,
family_id,
profile_id,
relative_id,
role,
status,
is_active,
created_at
`
)
.eq("family_id", familyId)
.eq("status", "pending")
.order("created_at", {
ascending: false,
});

if (requestsError) {
throw requestsError;
}

// Return an empty list when there are no requests.
if (!requests || requests.length === 0) {
return NextResponse.json(
{
success: true,
requests: [],
count: 0,
message: "No pending membership requests.",
},
{
status: 200,
headers: {
"Cache-Control": "no-store",
},
}
);
}

// 9. Collect unique profile IDs
const profileIds = [
...new Set(
requests
.map((item) => item.profile_id)
.filter(
(id): id is number =>
id !== null && id !== undefined
)
),
];

// 10. Collect unique relative IDs
const relativeIds = [
...new Set(
requests
.map((item) => item.relative_id)
.filter(
(id): id is number =>
id !== null && id !== undefined
)
),
];

let profiles: any[] = [];
let relatives: any[] = [];

// 11. Retrieve applicant profiles
if (profileIds.length > 0) {
const {
data: profileData,
error: profilesError,
} = await admin
.from("profiles")
.select(
"id, user_id, full_name:display_name, avatar_url"
)
.in("id", profileIds);

if (profilesError) {
// Fallback if avatar_url is unavailable.
const {
data: fallbackProfiles,
error: fallbackError,
} = await admin
.from("profiles")
.select(
"id, user_id, full_name:display_name"
)
.in("id", profileIds);

if (fallbackError) {
throw fallbackError;
}

profiles = fallbackProfiles || [];
} else {
profiles = profileData || [];
}
}

// 12. Retrieve associated family-tree relatives
if (relativeIds.length > 0) {
const {
data: relativeData,
error: relativesError,
} = await admin
.from("family_relatives")
.select(
"id, full_name, relationship, email, profile_id"
)
.in("id", relativeIds)
.eq("family_id", familyId);

if (relativesError) {
throw relativesError;
}

relatives = relativeData || [];
}

// 13. Attach profile and relative information
const enrichedRequests = requests.map((item) => {
const applicantProfile =
profiles.find(
(person) => person.id === item.profile_id
) || null;

const relative =
relatives.find(
(person) => person.id === item.relative_id
) || null;

return {
...item,

profile: applicantProfile,

relative: relative,

applicantName:
applicantProfile?.full_name ||
relative?.full_name ||
"Unknown applicant",

applicantEmail:
relative?.email || null,
};
});

// 14. Return pending requests
return NextResponse.json(
{
success: true,
requests: enrichedRequests,
count: enrichedRequests.length,
},
{
status: 200,
headers: {
"Cache-Control":
"no-store, no-cache, must-revalidate",
Pragma: "no-cache",
Expires: "0",
},
}
);

} catch (error) {
console.error(
"Pending family membership error:",
error
);

return NextResponse.json(
{
success: false,
error:
error instanceof Error
? error.message
: "Unable to load pending membership requests.",
},
{ status: 500 }
);
}
}
