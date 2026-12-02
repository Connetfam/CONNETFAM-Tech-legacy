import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes } from "crypto";

export const runtime = "nodejs";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;

const publishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const secretKey = process.env.SUPABASE_SECRET_KEY!;

const supabaseAdmin = createClient(supabaseUrl, secretKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

const normalize = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, " ");

export async function POST(request: NextRequest) {
  let createdRelativeId: number | null = null;
  let familyId: number | null = null;

  try {
    const authorization = request.headers.get("authorization");

    if (!authorization?.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      );
    }

    const accessToken = authorization.substring(7);
    const authClient = createClient(supabaseUrl, publishableKey);

    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser(accessToken);

    if (authError || !user) {
      return NextResponse.json(
        { error: "Invalid session." },
        { status: 401 }
      );
    }

    const body = await request.json();

    familyId = Number(body.familyId);

    const fullName =
      typeof body.fullName === "string" ? body.fullName.trim() : "";

    const relationship =
      typeof body.relationship === "string"
        ? body.relationship.trim()
        : "";

    const email =
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";

    const requestedRelativeId =
      body.relativeId !== undefined && body.relativeId !== null
        ? Number(body.relativeId)
        : null;

    if (!Number.isSafeInteger(familyId) || familyId <= 0) {
      return NextResponse.json(
        { error: "A valid family is required." },
        { status: 400 }
      );
    }

    if (!fullName || fullName.length > 150) {
      return NextResponse.json(
        { error: "Please enter a valid full name." },
        { status: 400 }
      );
    }

    if (!relationship || relationship.length > 100) {
      return NextResponse.json(
        { error: "Please enter their relationship to the family." },
        { status: 400 }
      );
    }

    if (
      email &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return NextResponse.json(
        { error: "Please enter a valid email address." },
        { status: 400 }
      );
    }

    if (
      requestedRelativeId !== null &&
      (!Number.isSafeInteger(requestedRelativeId) ||
        requestedRelativeId <= 0)
    ) {
      return NextResponse.json(
        { error: "Invalid family member selected." },
        { status: 400 }
      );
    }

    // Find the user's profile.

    const { data: profile, error: profileError } =
      await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: "Your profile could not be found." },
        { status: 404 }
      );
    }

    // Verify active membership.

    const { data: membership, error: membershipError } =
      await supabaseAdmin
        .from("family_members")
        .select("id, role")
        .eq("family_id", familyId)
        .eq("profile_id", profile.id)
        .eq("status", "active")
        .eq("is_active", true)
        .maybeSingle();

    if (membershipError || !membership) {
      return NextResponse.json(
        { error: "You do not have active access to this family." },
        { status: 403 }
      );
    }

    if (!["owner", "admin"].includes(membership.role)) {
      return NextResponse.json(
        {
          error:
            "Only family owners and admins can invite members.",
        },
        { status: 403 }
      );
    }

    // Confirm family exists.

    const { data: family, error: familyError } =
      await supabaseAdmin
        .from("families")
        .select("id, name")
        .eq("id", familyId)
        .maybeSingle();

    if (familyError || !family) {
      return NextResponse.json(
        { error: "Family could not be found." },
        { status: 404 }
      );
    }

    let relative: {
      id: number;
      full_name: string;
      profile_id: string | null;
    } | null = null;

    // OPTION 1: The user explicitly selected an existing relative.

    if (requestedRelativeId !== null) {
      const { data: existingRelative, error: relativeError } =
        await supabaseAdmin
          .from("family_relatives")
          .select("id, full_name, profile_id")
          .eq("id", requestedRelativeId)
          .eq("family_id", familyId)
          .maybeSingle();

      if (relativeError || !existingRelative) {
        return NextResponse.json(
          { error: "The selected family member could not be found." },
          { status: 404 }
        );
      }

      relative = existingRelative;
    } else {
      // OPTION 2: Look for an existing matching relative.

      const { data: relatives, error: relativesError } =
        await supabaseAdmin
          .from("family_relatives")
          .select("id, full_name, relationship, email, profile_id")
          .eq("family_id", familyId);

      if (relativesError) {
        console.error("Relative lookup error:", relativesError);

        return NextResponse.json(
          { error: "Could not check existing family members." },
          { status: 500 }
        );
      }

      const matches = (relatives || []).filter((item) => {
        const sameName =
          normalize(item.full_name || "") === normalize(fullName);

        const sameRelationship =
          normalize(item.relationship || "") ===
          normalize(relationship);

        const sameEmail = email
          ? normalize(item.email || "") === normalize(email)
          : true;

        return sameName && sameRelationship && sameEmail;
      });

      if (matches.length > 1) {
        return NextResponse.json(
          {
            error:
              "More than one matching family member exists. Please select the correct existing member before inviting.",
            code: "MULTIPLE_RELATIVE_MATCHES",
          },
          { status: 409 }
        );
      }

      if (matches.length === 1) {
        relative = {
          id: matches[0].id,
          full_name: matches[0].full_name,
          profile_id: matches[0].profile_id,
        };
      }
    }

    // Prevent inviting someone who already has a linked account.

    if (relative?.profile_id) {
      return NextResponse.json(
        {
          error:
            "This family member already has a registered account linked to the family.",
        },
        { status: 409 }
      );
    }

    // Create a relative only if no existing one was found.

    if (!relative) {
      const { data: newRelative, error: createRelativeError } =
        await supabaseAdmin
          .from("family_relatives")
          .insert({
            family_id: familyId,
            full_name: fullName,
            relationship,
            email: email || null,
            profile_id: null,
            created_by: user.id,
          })
          .select("id, full_name, profile_id")
          .single();

      if (createRelativeError || !newRelative) {
        console.error(
          "Family relative creation error:",
          createRelativeError
        );

        return NextResponse.json(
          { error: "Could not add this person to the family tree." },
          { status: 500 }
        );
      }

      relative = newRelative;
      createdRelativeId = newRelative.id;
    }

    // Check for an existing pending invitation.

    const { data: existingInvitation, error: pendingError } =
      await supabaseAdmin
        .from("family_invitations")
        .select("id")
        .eq("family_id", familyId)
        .eq("relative_id", relative.id)
        .eq("status", "pending")
        .gt("expires_at", new Date().toISOString())
        .limit(1)
        .maybeSingle();

    if (pendingError) {
      throw pendingError;
    }

    if (existingInvitation) {
      if (createdRelativeId !== null) {
        await supabaseAdmin
          .from("family_relatives")
          .delete()
          .eq("id", createdRelativeId)
          .eq("family_id", familyId);

        createdRelativeId = null;
      }

      return NextResponse.json(
        {
          error: "An active invitation already exists for this person.",
        },
        { status: 409 }
      );
    }

    // Generate secure invitation token.

    const token = randomBytes(32).toString("hex");

    const tokenHash = createHash("sha256")
      .update(token)
      .digest("hex");

    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000
    ).toISOString();

    // Create invitation.

    const { error: invitationError } =
      await supabaseAdmin
        .from("family_invitations")
        .insert({
          family_id: familyId,
          relative_id: relative.id,
          invited_by: user.id,
          token_hash: tokenHash,
          invited_email: email || null,
          status: "pending",
          expires_at: expiresAt,
        });

    if (invitationError) {
      console.error(
        "Invitation creation error:",
        invitationError
      );

      if (createdRelativeId !== null) {
        await supabaseAdmin
          .from("family_relatives")
          .delete()
          .eq("id", createdRelativeId)
          .eq("family_id", familyId);

        createdRelativeId = null;
      }

      return NextResponse.json(
        { error: "Could not create the invitation." },
        { status: 500 }
      );
    }

    const baseUrl =
      process.env.NEXT_PUBLIC_SITE_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      request.nextUrl.origin;

    const invitationLink =
      `${baseUrl.replace(/\/$/, "")}/join/${token}`;

    return NextResponse.json({
      success: true,
      invitationType: createdRelativeId
        ? "new_relative"
        : "existing_relative",
      invitationLink,
      relativeId: relative.id,
      relativeName: relative.full_name,
      familyName: family.name,
      expiresAt,
    });
  } catch (error) {
    console.error("Invitation API error:", error);

    if (createdRelativeId !== null && familyId !== null) {
      await supabaseAdmin
        .from("family_relatives")
        .delete()
        .eq("id", createdRelativeId)
        .eq("family_id", familyId);
    }

    return NextResponse.json(
      {
        error:
          "Something went wrong while creating the invitation.",
      },
      { status: 500 }
    );
  }
}
