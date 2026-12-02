import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createHash } from "crypto";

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

export async function POST(request: NextRequest) {
  try {
    // 1. Verify authentication.

    const authorization = request.headers.get("authorization");

    if (!authorization?.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Please log in first." },
        { status: 401 }
      );
    }

    if (!supabaseUrl || !publishableKey || !process.env.SUPABASE_SECRET_KEY) {
      throw new Error("Supabase environment variables are missing.");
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
        { error: "Your session is invalid." },
        { status: 401 }
      );
    }

    // 2. Validate invitation token.

    const body = await request.json();
    const token = body.token;

    if (
      typeof token !== "string" ||
      !/^[a-f0-9]{64}$/i.test(token)
    ) {
      return NextResponse.json(
        { error: "Invalid invitation token." },
        { status: 400 }
      );
    }

    const tokenHash = createHash("sha256")
      .update(token)
      .digest("hex");

    // 3. Find invitation.

    const {
      data: invitation,
      error: invitationError,
    } = await supabaseAdmin
      .from("family_invitations")
      .select(
        "id, family_id, relative_id, invited_by, invited_email, status, expires_at"
      )
      .eq("token_hash", tokenHash)
      .maybeSingle();

    if (invitationError) throw invitationError;

    if (!invitation) {
      return NextResponse.json(
        { error: "Invitation not found." },
        { status: 404 }
      );
    }

    if (invitation.status !== "pending") {
      return NextResponse.json(
        {
          error: "This invitation is no longer available."
        },
        { status: 400 }
      );
    }

    if (
      new Date(invitation.expires_at).getTime() < Date.now()
    ) {
      return NextResponse.json(
        { error: "This invitation has expired." },
        { status: 400 }
      );
    }

    // 4. Verify invited email.

    if (
      invitation.invited_email &&
      invitation.invited_email.toLowerCase() !==
        user.email?.toLowerCase()
    ) {
      return NextResponse.json(
        {
          error:
            "Please log in using the email address invited to this family."
        },
        { status: 403 }
      );
    }

    // 5. Find applicant profile.

    const {
      data: profile,
      error: profileError,
    } = await supabaseAdmin
      .from("profiles")
      .select("id, user_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (profileError) throw profileError;

    if (!profile) {
      return NextResponse.json(
        { error: "Your profile could not be found." },
        { status: 404 }
      );
    }

    // 6. Verify existing family-tree relative.

    if (invitation.relative_id) {
      const {
        data: relative,
        error: relativeError,
      } = await supabaseAdmin
        .from("family_relatives")
        .select("id, profile_id")
        .eq("id", invitation.relative_id)
        .eq("family_id", invitation.family_id)
        .maybeSingle();

      if (relativeError) throw relativeError;

      if (!relative) {
        return NextResponse.json(
          {
            error:
              "The invited family-tree person could not be found."
          },
          { status: 404 }
        );
      }

      if (
        relative.profile_id &&
        relative.profile_id !== profile.id
      ) {
        return NextResponse.json(
          {
            error:
              "This family-tree person is already linked to another account."
          },
          { status: 409 }
        );
      }
    }

    // 7. Find existing membership.

    const {
      data: existingMembership,
      error: existingError,
    } = await supabaseAdmin
      .from("family_members")
      .select("id, status, relative_id, is_active")
      .eq("family_id", invitation.family_id)
      .eq("profile_id", profile.id)
      .limit(1)
      .maybeSingle();

    if (existingError) throw existingError;

    let membershipId: number;

    if (existingMembership) {

      // Already an active member.

      if (
        existingMembership.status === "active" &&
        existingMembership.is_active === true
      ) {
        return NextResponse.json({
          success: true,
          status: "active",
          familyId: invitation.family_id,
          message: "You are already an active family member."
        });
      }

      // A fresh invitation allows a previously rejected
      // membership to be submitted again.

      if (existingMembership.status === "rejected") {

        const {
          data: renewedMembership,
          error: renewError,
        } = await supabaseAdmin
          .from("family_members")
          .update({
            status: "pending",
            is_active: false,
            relative_id:
              existingMembership.relative_id ||
              invitation.relative_id,
            role: "member",
            invited_by: invitation.invited_by,
            created_by: invitation.invited_by,
          })
          .eq("id", existingMembership.id)
          .eq("status", "rejected")
          .select("id")
          .maybeSingle();

        if (renewError) throw renewError;

        if (!renewedMembership) {
          return NextResponse.json(
            {
              error:
                "Your request could not be renewed. Please refresh and try again."
            },
            { status: 409 }
          );
        }

        membershipId = renewedMembership.id;
      }

      // Existing pending request.

      else if (existingMembership.status === "pending") {

        if (
          !existingMembership.relative_id &&
          invitation.relative_id
        ) {
          const { error: relativeUpdateError } =
            await supabaseAdmin
              .from("family_members")
              .update({
                relative_id: invitation.relative_id,
              })
              .eq("id", existingMembership.id)
              .eq("status", "pending");

          if (relativeUpdateError) {
            throw relativeUpdateError;
          }
        }

        membershipId = existingMembership.id;
      }

      else {
        return NextResponse.json(
          {
            error:
              "This membership cannot be renewed. Please contact the family owner."
          },
          { status: 409 }
        );
      }

    } else {

      // 8. Create a new pending membership.

      const {
        data: newMembership,
        error: membershipError,
      } = await supabaseAdmin
        .from("family_members")
        .insert({
          family_id: invitation.family_id,
          profile_id: profile.id,
          relative_id: invitation.relative_id,
          role: "member",
          status: "pending",
          is_active: false,
          invited_by: invitation.invited_by,
          created_by: invitation.invited_by,
        })
        .select("id")
        .single();

      if (membershipError || !newMembership) {
        console.error(
          "Membership creation error:",
          membershipError
        );

        return NextResponse.json(
          {
            error:
              "Could not create your membership request."
          },
          { status: 500 }
        );
      }

      membershipId = newMembership.id;
    }

    // 9. Mark invitation as accepted.

    const {
      data: acceptedInvitation,
      error: updateInvitationError,
    } = await supabaseAdmin
      .from("family_invitations")
      .update({
        status: "accepted",
        accepted_by: user.id,
        accepted_at: new Date().toISOString(),
      })
      .eq("id", invitation.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();

    if (updateInvitationError) {
      throw updateInvitationError;
    }

    if (!acceptedInvitation) {
      return NextResponse.json(
        {
          error:
            "The invitation has already been accepted or is no longer available."
        },
        { status: 409 }
      );
    }

    // 10. Find active family owners.

    const {
      data: owners,
      error: ownersError,
    } = await supabaseAdmin
      .from("family_members")
      .select("profile_id")
      .eq("family_id", invitation.family_id)
      .eq("role", "owner")
      .eq("status", "active")
      .eq("is_active", true);

    if (ownersError) throw ownersError;

    const ownerProfileIds = [
      ...new Set(
        (owners || []).map((owner) => owner.profile_id)
      ),
    ];

    let notificationCreated = false;

    // 11. Notify family owners.

    if (ownerProfileIds.length > 0) {

      const {
        data: ownerProfiles,
        error: ownerProfilesError,
      } = await supabaseAdmin
        .from("profiles")
        .select("user_id")
        .in("id", ownerProfileIds);

      if (ownerProfilesError) throw ownerProfilesError;

      const notifications = (ownerProfiles || []).map(
        (ownerProfile) => ({
          user_id: ownerProfile.user_id,
          actor_user_id: user.id,
          family_id: invitation.family_id,
          type: "family_join_request",
          title: "New family membership request",
          message:
            "Someone has requested to join your family. Review their request.",
          link: "/dashboard/family-members",
          is_read: false,
          metadata: {
            membership_id: membershipId,
            family_id: invitation.family_id,
          },
        })
      );

      if (notifications.length > 0) {
        const {
          error: notificationError,
        } = await supabaseAdmin
          .from("notifications")
          .insert(notifications);

        if (notificationError) {
          console.error(
            "Notification creation error:",
            notificationError
          );
        } else {
          notificationCreated = true;
        }
      }
    }

    // 12. Return pending status.

    return NextResponse.json(
      {
        success: true,
        status: "pending",
        familyId: invitation.family_id,
        membershipId,
        notificationCreated,
        message:
          "Your membership request has been sent. The family owner must approve it before you can access the family workspace."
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
      "Invitation acceptance error:",
      error
    );

    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Something went wrong while accepting the invitation."
      },
      { status: 500 }
    );
  }
}
