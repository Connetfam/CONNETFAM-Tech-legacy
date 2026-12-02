import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

export async function DELETE(request: NextRequest) {
try {
const authorization = request.headers.get("authorization");

if (!authorization?.startsWith("Bearer ")) {
return NextResponse.json(
{ success: false, error: "Please log in first." },
{ status: 401 }
);
}

const token = authorization.substring(7);

const authClient = createClient(
supabaseUrl,
publishableKey
);

const {
data: { user },
error: authError,
} = await authClient.auth.getUser(token);

if (authError || !user) {
return NextResponse.json(
{ success: false, error: "Your session is invalid." },
{ status: 401 }
);
}

const body = await request.json();

const relativeId = Number(body.relativeId);
const familyId = Number(body.familyId);

if (
!Number.isInteger(relativeId) ||
relativeId <= 0 ||
!Number.isInteger(familyId) ||
familyId <= 0
) {
return NextResponse.json(
{ success: false, error: "Invalid family member details." },
{ status: 400 }
);
}

const { data, error } = await supabaseAdmin.rpc(
"delete_family_relative",
{
p_relative_id: relativeId,
p_family_id: familyId,
p_user_id: user.id,
}
);

if (error) {
console.error("Family relative deletion error:", error);

return NextResponse.json(
{
success: false,
error: error.message || "Unable to delete this family member.",
},
{ status: 400 }
);
}

return NextResponse.json({
success: true,
message: "Family member deleted successfully.",
data,
});
} catch (error) {
console.error("Delete API error:", error);

return NextResponse.json(
{
success: false,
error:
error instanceof Error
? error.message
: "Something went wrong.",
},
{ status: 500 }
);
}
}
