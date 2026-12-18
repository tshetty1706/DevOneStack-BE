/**
 * Centralized Server-Side Authorization Engine for DevOneStack
 * can(user, action, space)
 */

export function can(user, action, space) {
  if (!space) return false;

  const userId = user?._id ? user._id.toString() : (user ? user.toString() : null);
  const ownerId = space.owner?._id ? space.owner._id.toString() : space.owner?.toString();
  const isOwner = Boolean(userId && ownerId && userId === ownerId);

  switch (action) {
    case 'view':
      // Public spaces are viewable by anyone (including guests/logged-out visitors)
      if (space.visibility === 'public') return true;
      // Private spaces only viewable by owner
      return isOwner;

    case 'edit_items':
      // Only owner can create, edit, move, delete items
      return isOwner;

    case 'manage_space':
    case 'delete_space':
    case 'change_visibility':
    case 'publish':
      return isOwner;

    case 'star':
      // Only public spaces can be starred by logged in non-owners
      if (space.visibility !== 'public') return false;
      return Boolean(userId && !isOwner);

    default:
      return false;
  }
}

