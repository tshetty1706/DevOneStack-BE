/**
 * Centralized Server-Side Authorization Engine for DevOneStack
 * can(user, action, space)
 */

export function getCollaboratorRole(userId, space) {
  if (!userId || !space?.collaborators?.length) return null;
  const uid = userId.toString();
  const entry = space.collaborators.find((c) => {
    const cId = c.user?._id ? c.user._id.toString() : c.user?.toString();
    return cId === uid;
  });
  return entry ? entry.role : null;
}

export function can(user, action, space) {
  if (!space) return false;

  const userId = user?._id ? user._id.toString() : (user ? user.toString() : null);
  const ownerId = space.owner?._id ? space.owner._id.toString() : space.owner?.toString();
  const isOwner = Boolean(userId && ownerId && userId === ownerId);
  const collabRole = getCollaboratorRole(userId, space);
  const isCollaborator = collabRole === 'edit' || collabRole === 'view';
  const isEditor = collabRole === 'edit';

  switch (action) {
    case 'view':
      if (space.visibility === 'public') return true;
      return isOwner || isCollaborator;

    case 'edit_items':
      return isOwner || isEditor;

    case 'manage_space':
    case 'delete_space':
      return isOwner;

    case 'change_visibility':
    case 'publish':
      if (!isOwner) return false;
      if (space.clonedFrom?.spaceId && space.cloneCapabilities?.canPublish === false) {
        return false;
      }
      return true;

    case 'manage_collaborators':
      if (!isOwner) return false;
      if (space.clonedFrom?.spaceId && space.cloneCapabilities?.canInviteCollaborators === false) {
        return false;
      }
      return true;

    case 'manage_clone_permissions':
      if (!isOwner) return false;
      if (space.clonedFrom?.spaceId && space.cloneCapabilities?.canAllowCloning === false) {
        return false;
      }
      return true;

    case 'star':
      if (!userId) return false;
      if (space.visibility === 'public') return true;
      return isOwner || isCollaborator;

    case 'clone':
      if (space.visibility !== 'public') return false;
      if (!space.clonePermissions?.allowCloning) return false;
      return Boolean(userId && !isOwner);

    default:
      return false;
  }
}
