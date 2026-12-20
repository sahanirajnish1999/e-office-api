import mongoose from 'mongoose';
import { Note } from '../../models/collaboration/note.model.js';
import { User } from '../../models/users/user.model.js';

const { isValidObjectId } = mongoose;

const getRoleScopeFilter = (user) => {
  const { role, ministryId, departmentId } = user || {};
  if (role === 'super_admin') return {};
  if (role === 'ministry_admin') {
    return ministryId ? { ministryId } : null;
  }
  if (role === 'department_admin' || role === 'employee') {
    return departmentId ? { departmentId } : null;
  }
  return null;
};

export const createNote = async (req, res, next) => {
  try {
    const { title, content, recipientIds } = req.body;

    if (!title?.trim() || !content?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'title and content are required',
      });
    }

    if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'recipientIds must be a non-empty array',
      });
    }

    const uniqueRecipientIds = [...new Set(recipientIds.map(String))];
    if (uniqueRecipientIds.some((id) => !isValidObjectId(id))) {
      return res.status(400).json({
        success: false,
        message: 'One or more recipientIds are invalid',
      });
    }

    if (uniqueRecipientIds.includes(String(req.user.id))) {
      return res.status(400).json({
        success: false,
        message: 'You cannot send a note to yourself',
      });
    }

    const scopeFilter = getRoleScopeFilter(req.user);
    if (!scopeFilter) {
      return res.status(403).json({
        success: false,
        message: 'Your account lacks ministry or department scope to send notes',
      });
    }

    const validCount = await User.countDocuments({
      _id: { $in: uniqueRecipientIds },
      isActive: true,
      ...scopeFilter,
    });

    if (validCount !== uniqueRecipientIds.length) {
      return res.status(403).json({
        success: false,
        message: 'One or more recipients are inactive or outside your role scope',
      });
    }

    const note = await Note.create({
      title: title.trim(),
      content: content.trim(),
      senderId: req.user.id,
      recipientIds: uniqueRecipientIds,
    });

    return res.status(201).json({
      success: true,
      data: {
        _id: note._id,
        title: note.title,
        createdAt: note.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const listNotes = async (req, res, next) => {
  try {
    const box = req.query.box === 'sent' ? 'sent' : 'inbox';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter =
      box === 'sent'
        ? { senderId: req.user.id }
        : { recipientIds: req.user.id };

    const query = Note.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    if (box === 'inbox') {
      query.select('_id title senderId createdAt').populate('senderId', '_id name email');
    } else {
      query.select('_id title createdAt');
    }

    const [data, total] = await Promise.all([
      query.lean(),
      Note.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      data,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getNoteById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid note ID' });
    }

    const note = await Note.findById(id)
      .select('_id title content senderId recipientIds createdAt updatedAt')
      .lean();

    if (!note) {
      return res.status(404).json({ success: false, message: 'Note not found' });
    }

    const userId = String(req.user.id);
    const isSender = String(note.senderId) === userId;
    const isRecipient = note.recipientIds.some((rid) => String(rid) === userId);

    if (!isSender && !isRecipient) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    if (isSender) {
      const recipients = await User.find({ _id: { $in: note.recipientIds } })
        .select('_id name email')
        .lean();

      return res.status(200).json({
        success: true,
        data: {
          _id: note._id,
          title: note.title,
          content: note.content,
          recipientIds: recipients,
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        },
      });
    }

    const sender = await User.findById(note.senderId)
      .select('_id name email')
      .lean();

    return res.status(200).json({
      success: true,
      data: {
        _id: note._id,
        title: note.title,
        content: note.content,
        senderId: sender,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const updateNote = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid note ID' });
    }

    const updates = {};
    if (typeof req.body.title === 'string' && req.body.title.trim()) {
      updates.title = req.body.title.trim();
    }
    if (typeof req.body.content === 'string' && req.body.content.trim()) {
      updates.content = req.body.content.trim();
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Provide title or content to update',
      });
    }

    const note = await Note.findOneAndUpdate(
      { _id: id, senderId: req.user.id },
      { $set: updates },
      { new: true, runValidators: true }
    )
      .select('_id title content updatedAt')
      .lean();

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found or you are not the sender',
      });
    }

    return res.status(200).json({
      success: true,
      data: note,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteNote = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid note ID' });
    }

    const deleted = await Note.findOneAndDelete({
      _id: id,
      senderId: req.user.id,
    }).lean();

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Note not found or you are not the sender',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Note deleted',
    });
  } catch (error) {
    next(error);
  }
};
