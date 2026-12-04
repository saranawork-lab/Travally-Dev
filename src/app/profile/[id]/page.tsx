import { getCurrentUser } from "@/lib/auth";
import { ProfileService } from "@/server/services/profileService";
import { CommunityService } from "@/server/services/communityService";
import PublicProfileClient from "./PublicProfileClient";

export const dynamic = "force-dynamic";

export default async function PublicProfilePage({ params }: { params: { id: string } }) {
  const { id } = params;
  const currentUser = await getCurrentUser();

  const [profileRes, instantsRes] = await Promise.all([
    ProfileService.getPublicProfile(id, currentUser?.id),
    CommunityService.getInstants({ userId: id, limit: 20 }),
  ]);

  const initialUser = "user" in profileRes ? profileRes.user : null;
  const initialInstants = instantsRes?.instants || instantsRes?.posts || [];

  return (
    <PublicProfileClient
      initialUser={initialUser}
      initialInstants={initialInstants}
    />
  );
}
