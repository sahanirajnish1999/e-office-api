import { verifyToken } from '../../utils/shared/token.util.js';
import { User } from '../../models/users/user.model.js';

export const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Format: "Bearer <token>"

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access token required in Authorization header (Bearer <token>)',
    });
  }

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch (_err) {
    return res.status(403).json({
      success: false,
      message: 'Invalid or expired token',
    });
  }

  try {
    // Lean read without sensitive auth fields; falls back cleanly for plain mock stubs
    const userQuery = User.findById(decoded.id);
    const selectedQuery =
      typeof userQuery?.select === 'function'
        ? userQuery.select('-password -passwordResetToken -passwordResetExpires')
        : userQuery;
    const user =
      typeof selectedQuery?.lean === 'function'
        ? await selectedQuery.lean()
        : await selectedQuery;

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User no longer exists',
      });
    }

    if (user && !user.id && user._id) {
      user.id = user._id.toString();
    }

    if (user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: 'Account is deactivated. Please contact administrator.',
      });
    }

    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};
