export const sameId = (a, b) => Boolean(a && b && a.toString() === b.toString());

export const canManageAcknowledgement = (user, receipt, sentByUser = false) => {
  const id = user?.id || user?._id;
  if (receipt.status === 'closed') return false;
  return sameId(id, receipt.currentHolderId) ||
    (receipt.status === 'created' && sameId(id, receipt.createdBy)) ||
    sentByUser;
};

export const validateAcknowledgementRecipients = (items) => {
  if (!Array.isArray(items) || !items.length || items.length > 100) {
    return 'Provide between 1 and 100 recipients';
  }
  for (const r of items) {
    if (!r || !['public', 'internal', 'external'].includes(r.type) ||
      typeof r.name !== 'string' || !r.name.trim() || r.name.trim().length > 200) {
      return 'Each recipient requires a valid type and name';
    }
    if (r.type === 'public' && !['self', 'cru'].includes(r.dispatchMode)) {
      return 'Public recipients require self or cru dispatchMode';
    }
    if (r.type !== 'public' && r.dispatchMode !== 'eoffice') {
      return 'Internal and external recipients require eoffice dispatchMode';
    }
    if (r.email && (typeof r.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email))) {
      return 'Invalid recipient email';
    }
    if (r.deliveryModes !== undefined && (!Array.isArray(r.deliveryModes) ||
      r.deliveryModes.some((m) => !['postal', 'email', 'sms', 'eoffice'].includes(m)))) {
      return 'Invalid deliveryModes';
    }
    if (r.emailSubject != null && (typeof r.emailSubject !== 'string' || r.emailSubject.length > 300 || /[\r\n]/.test(r.emailSubject))) return 'Invalid email subject';
    if (r.emailMessage != null && (typeof r.emailMessage !== 'string' || r.emailMessage.length > 100000)) return 'Invalid email message';
    if (r.deliveryModes?.includes('email') && !r.email) return 'Email delivery requires an email';
    if (r.deliveryModes?.includes('sms') && !r.mobile) return 'SMS delivery requires a mobile number';
  }
  return null;
};

// Match the existing target-user picker scope.
export const acknowledgementUserScope = (user) => {
  if (user?.role === 'super_admin') return { isActive: true };
  if (user?.role === 'ministry_admin' && user.ministryId) return { isActive: true, ministryId: user.ministryId };
  if (['department_admin', 'employee'].includes(user?.role) && user.departmentId) {
    return { isActive: true, departmentId: user.departmentId };
  }
  return null;
};

export const publicRecipientFields = (recipient) => {
  const limits = { name: 200, designation: 200, address: 1000, organization: 300,
    ministryDepartment: 300, country: 100, state: 100, city: 100, pincode: 30,
    landline: 50, fax: 50, email: 254, mobile: 50 };
  const result = {};
  for (const [key, limit] of Object.entries(limits)) {
    if (recipient[key] != null && (typeof recipient[key] !== 'string' || recipient[key].trim().length > limit)) return null;
    result[key] = (recipient[key] || '').trim();
  }
  return result;
};
