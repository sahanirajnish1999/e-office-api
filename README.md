# Enterprise E-Office & Document Collaboration REST API

A modular Express.js & MongoDB (Mongoose) backend implementing a **Ministry → Department → Employee** hierarchy, granular RBAC, document lifecycle and custody forwarding, digital signatures with OTP verification, notifications, and employee break/timeline tracking.

---

## Key Features

1. **Multi-Tier Hierarchy & Granular RBAC**:
   - **Super Admin (`super_admin`)**: Global platform management, Ministry & Admin provisioning, full document access, permanent deletion, and system-wide reporting.
   - **Ministry Admin (`ministry_admin`)**: Scoped to assigned Ministries, their Departments, Employees, Documents, and user break timelines.
   - **Department Admin (`department_admin`)**: Scoped to their assigned Department; creates Employees, manages permissions, reviews replicas/files/stickies, and handles department forwards.
   - **Employee (`employee`)**: Granular boolean flags in `User.permissions` enforced via `checkPermission(...)` and per-document access via `DocumentPermission` (`general`, `department_only`, `all_employees`, `restricted`).

2. **Document Management, Metadata & Multi-File Storage**:
   - **Correspondence Metadata & Contact Isolation**: Documents store file numbers (`MOR/DEPT/YEAR/F-###`), subject, highlights, and classification enums (`language`, `formsOfCommunication`, `deliveryMode`, `mode`, `senderType`, `vip`, `mainCategory`, `subCategory`), while sender contact details are stored cleanly in `DocumentContact` (`documentId`-linked).
   - **Multi-File Attachments (`DocumentFile`) & Archival**: Attach multiple PDF/image files per document, track page counts and approval review status, archive/preserve documents, search A–Z alphabetical indexes, and perform partial (`my-access`, `department`) or permanent (`super_admin`) deletions.
   - **Static Dropdown Options (`/api/document-options`)**: Zero-DB-query public endpoint returning `{ name, value }` enums from `src/config/document.options.js`.

3. **Forwarding Custody Lifecycle & Workflow Statuses**:
   - Forward documents to target Departments or specific Officers with lifecycle stages: `draft` → `sent` → `resend` → `recall` / `receive` (tracking `isPhysicalFileReceived`, `physicalFileReceivedTime`, and `receiveRemarks` directly in `DocumentForward`; recipient permissions stay locked until received).
   - Query live status listings & chronological timelines (`draft`, `sent`, `resend`, `receive`, `recalled`) aggregated directly from `DocumentForward` via `/api/document-statuses`.

4. **Collaboration, Digital Signatures & Audit Logs**:
   - **Remarks & Stickies**: Contextual remarks (`DocumentRemark`), document sticky notes (`DocumentSticky` with approval), and personal workspace notes (`VirtualStickyNote`).
   - **OTP Digital Signatures (`DocumentSignature`)**: Request signature with IP/device metadata, email a 6-digit verification OTP, verify OTP, and submit for admin approval.
   - **Replicas & Audit Trail**: Employees fork proposals (`DocumentReplica`) for admin review; every action is immutably recorded in `DocumentLog`.

5. **Notifications, User Break Tracker & Email Templates**:
   - **Notifications**: Role-targeted broadcasts & individual alerts with per-user read receipts (`NotificationRead`), unread counters, and single/bulk read marking.
   - **Break / Status Timeline (`/api/user-status`)**: Track `busy`, `meeting`, `tea_break`, `lunch_break`, and `others` with estimated countdowns, early/on-time/overtime resume classification (`UserTimeline`), passive `User.currentStatus`, pre-computed daily & lifetime `UserTimelineSummary` category rollups, and unified `GET /api/user-status/timeline` (accepts optional `?userId=` for admins).
   - **Validation & Email Templates**: Strict 10-digit / E.164 phone normalization with partial unique index, sequential employee IDs (`EMPLOYEE_ID_PREFIX`), and static HTML email templates in `src/templates/emails/`.

---

## Project Structure

Following the **dot-separated lowercase naming convention**:

```text
.
├── .env                                       # Local environment variables (gitignored)
├── .env.example                               # Sample environment configuration
├── .gitignore
├── package.json
├── package-lock.json
├── postman_collection.json                    # Ready-to-import Postman v2.1 collection
├── README.md
├── test/
│   └── index.test.js                          # Node native test suite (`node --test`)
├── uploads/
│   └── uploaded-files/                        # Document-scoped uploads (<documentId>/files|logo|replica/)
└── src/
    ├── config/
    │   ├── app.config.js                      # App, JWT, SMTP, upload & ID-prefix configuration
    │   ├── db.config.js                       # Mongoose connection bootstrap
    │   └── document.options.js                # Static dropdown enums (`{ name, value }`)
    ├── controllers/
    │   ├── auth.controller.js                 # Register, login, forgot/reset password
    │   ├── department.controller.js           # Department CRUD & ministry assignment
    │   ├── document.controller.js             # Document upload, search, archival, permissions, forwarding & deletions
    │   ├── document.file.controller.js        # Attached DocumentFile upload, list, review & delete
    │   ├── document.option.controller.js      # Public static dropdown options endpoint handler
    │   ├── document.remark.controller.js      # Document remarks CRUD
    │   ├── document.replica.controller.js     # File replica proposals & admin review
    │   ├── document.signature.controller.js   # OTP-based digital signature request & review
    │   ├── document.sticky.controller.js      # Document sticky notes & approval
    │   ├── document.workflow.status.controller.js # Aggregated document status list & timeline from DocumentForward
    │   ├── email.request.controller.js        # Email change requests & Super Admin approval
    │   ├── employee.controller.js             # Scoped employee onboarding & directory listing
    │   ├── ministry.controller.js             # Ministry hierarchy CRUD
    │   ├── notification.controller.js         # Notifications, broadcasts, counts & read receipts
    │   ├── receipt.controller.js              # Receipt diarization, inbox/sent search, forward & file conversion
    │   ├── user.controller.js                 # Profile, dashboard summary, permissions & admin creation
    │   ├── user.status.controller.js          # Break timer start/resume, unified timeline & team summary
    │   └── virtual.sticky.controller.js       # Personal virtual sticky notes workspace
    ├── middlewares/
    │   ├── auth.middleware.js                 # JWT Bearer verification & active user guard
    │   ├── document.access.middleware.js      # Ministry/department/permission document access guard
    │   ├── error.middleware.js                # 404, MongoDB 11000/ValidationError & centralized error handlers
    │   ├── permission.middleware.js           # Granular `User.permissions` check
    │   ├── role.middleware.js                 # `authorizeRoles(...)` RBAC guard
    │   └── upload.middleware.js               # Multer upload storage & error cleanup
    ├── models/
    │   ├── department.model.js                # Department schema (ministry-linked)
    │   ├── document.contact.model.js          # Isolated sender/contact details (`documentId` unique ref)
    │   ├── document.file.model.js             # Multi-file attachments & approval state
    │   ├── document.forward.model.js          # Forwarding custody lifecycle (`draft`/`sent`/`recalled`/`received`)
    │   ├── document.log.model.js              # Immutable document activity audit log
    │   ├── document.model.js                  # Core document governance & correspondence metadata schema
    │   ├── document.permission.model.js       # Per-user document access permissions (Pattern B)
    │   ├── document.remark.model.js           # Document remarks schema
    │   ├── document.replica.model.js          # Proposed document replicas schema
    │   ├── document.signature.model.js        # Digital signature OTP & verification audit schema
    │   ├── document.sticky.model.js           # Document-attached sticky notes schema
    │   ├── email.request.model.js             # Pending/reviewed email change requests schema
    │   ├── ministry.model.js                  # Ministry top-level hierarchy schema
    │   ├── notification.model.js              # Broadcast & targeted notifications schema
    │   ├── notification.read.model.js         # Per-user notification read receipts schema
    │   ├── receipt.model.js                   # Diarized Receipt (Dak) schema & TOC file linkage
    │   ├── user.model.js                      # User account, RBAC, permissions, hidden `currentStatus` & phone index
    │   ├── user.timeline.model.js             # Individual break/status session logs (`UserTimeline`)
    │   ├── user.timeline.summary.model.js     # Pre-computed daily & lifetime category rollups (`UserTimelineSummary`)
    │   └── virtual.sticky.model.js            # Personal virtual sticky notes schema
    ├── routes/
    │   ├── api.routes.js                      # Master `/api` router mount
    │   ├── auth.routes.js                     # `/api/auth`
    │   ├── department.routes.js               # `/api/departments`
    │   ├── document.option.routes.js          # `/api/document-options` (public)
    │   ├── document.routes.js                 # `/api/documents`
    │   ├── document.signature.routes.js       # `/api/documents/:id/signatures`
    │   ├── document.sticky.routes.js          # `/api/stickies`
    │   ├── document.workflow.status.routes.js # `/api/document-statuses`
    │   ├── email.request.routes.js            # `/api/email-requests`
    │   ├── employee.routes.js                 # `/api/employees`
    │   ├── ministry.routes.js                 # `/api/ministries`
    │   ├── notification.routes.js             # `/api/notifications`
    │   ├── receipt.routes.js                  # `/api/receipts`
    │   ├── user.routes.js                     # `/api/users`
    │   ├── user.status.routes.js              # `/api/user-status`
    │   └── virtual.sticky.routes.js           # `/api/virtual-stickies`
    ├── templates/
    │   └── emails/                            # Static HTML email templates
    │       ├── account-created.html
    │       ├── email-change.html
    │       ├── password-reset.html
    │       └── signature-otp.html
    ├── utils/
    │   ├── crypto.util.js                     # Secure random token generator & SHA-256 hasher
    │   ├── database.util.js                   # MongoDB connection helper
    │   ├── document.logger.js                 # Audit log writer helper
    │   ├── document.util.js                   # Sequential file number generator (`PREFIX/CODE/YEAR/F-###`)
    │   ├── email.template.util.js             # Static HTML template loader & HTML-escaped placeholder renderer
    │   ├── file.util.js                       # Document folder file mover & cleanup utilities
    │   ├── mail.util.js                       # Nodemailer SMTP/Ethereal transport & email dispatchers
    │   ├── pagination.util.js                 # Shared `page`/`pageSize` extraction & response formatter
    │   ├── token.util.js                      # JWT signing & verification helpers
    │   ├── user.util.js                       # Sequential employee ID generator (`PREFIX/CODE/001`)
    │   └── validator.util.js                  # Email, phone (10-digit/E.164) & ObjectId validators
    ├── app.js                                 # Express app, comment-safe JSON parser & error middleware
    └── server.js                              # HTTP server startup & DB initialization
```

---

## Environment Configuration

Create a `.env` file from `.env.example`:

```env
PORT=3000
FRONTEND_URL=http://localhost:5173
MONGODB_URI=mongodb://127.0.0.1:27017/express_node_db
JWT_SECRET=super_secret_jwt_key_example
JWT_EXPIRES_IN=1d
UPLOAD_DIR=uploads

# SMTP Configuration (falls back to Ethereal test account if empty)
SMTP_HOST=smtp.ethereal.email
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=

# Auto-generated employee ID prefix (e.g. MOR -> MOR/ENG/001)
EMPLOYEE_ID_PREFIX=MOR
# Optional organization branding URL used in emails
ORG_LOGO_URL=
```

---

## API Endpoints Overview

> Import [postman_collection.json](./postman_collection.json) for ready-to-run payloads, environment variables, and query filter examples.

### Authentication & Users
| Base Path | Endpoints | Access | Purpose |
| :--- | :--- | :--- | :--- |
| `/api/auth` | `POST /register`, `POST /login`, `POST /forgot-password`, `POST /reset-password/:token` | Public | User registration, JWT login, OTP/token password reset |
| `/api/ministries` | `POST /`, `GET /`, `GET /:id`, `PUT /:id`, `DELETE /:id` | Super Admin / Ministry Admin (`GET`) | Ministry hierarchy CRUD |
| `/api/departments` | `POST /`, `GET /`, `GET /:id`, `PUT /:id`, `PATCH /:id/ministry`, `DELETE /:id` | Super Admin / Ministry Admin | Department management & ministry assignment |
| `/api/users` | `POST /ministry-admins`, `POST /department-admins`, `POST /:userId/permissions`, `POST /department/:userId/permissions`, `GET /profile`, `GET /dashboard-summary`, `POST /last-active`, `GET /counts`, `GET /` | Role & Permission scoped | Admin creation, permission toggles, profile, counts |
| `/api/employees` | `POST /`, `GET /` | Super / Ministry / Dept Admin | Employee onboarding (sequential IDs) & scoped directory |
| `/api/email-requests` | `POST /`, `GET /my`, `GET /`, `PATCH /:id/review` | Authenticated / Super Admin (`review`) | Email change workflow with approval |

### Documents & Governance (`/api/documents`)
| Method | Endpoint | Access | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/documents` | Super Admin / Dept Admin (`canUploadDocuments`) | Upload files & create document + optional `contactDetails` |
| `GET` | `/api/documents` | Super Admin / Ministry Admin | Search & filter documents (`subject`, `fileNumber`, `departmentId`, `priority`, `dateFrom`, `dateTo`, `sortAlphabetical`) |
| `GET` | `/api/documents/alphabetical` (or `/alphabetical-index`) | `canSearchFiles` | A–Z alphabetical title index with single-day `createdDate`, `search`, and `accessUserName` filters |
| `GET` | `/api/documents/my-counts` (or `/counts`) | `canViewMyFiles` | User/admin document & pending-approval counts |
| `GET` | `/api/documents/files/counts` | Super Admin / Ministry Admin | Aggregate `DocumentFile` counts |
| `GET` | `/api/documents/dashboard-summary` | Authenticated | Combined document, approval, and notification dashboard counts |
| `GET` | `/api/documents/archived` (or `/preserved`) | `canViewMyFiles` | Paginated archived/preserved documents |
| `GET` | `/api/documents/logs` | Super Admin / Ministry Admin | Global document audit logs |
| `GET` | `/api/documents/:id` | `canViewMyFiles` + `canView` | Full document details, linked `DocumentContact`, files, forwards, remarks, stickies, replicas |
| `PUT` | `/api/documents/:id/contact` | `canViewMyFiles` + `canView` | Create or update `DocumentContact` (`documentId`-linked) |
| `PATCH` / `GET` / `POST` / `DELETE` | `/api/documents/:id/permissions*` | Super / Ministry / Dept Admin | Update audience, list paginated permissions, bulk grant, or revoke access |
| `POST` / `GET` | `/api/documents/:id/forward*` & `/forward/pending-receipt` | Permitted Accessors (`forward`/`send`/`resend`/`recall`) / Recipient (`receive`) | Multi-stage forwarding (`action`, `dueDate`, `notifyThrough`, `intimateTo`) & physical receipt tracking |
| `POST` / `GET` / `DELETE` | `/api/documents/:id/receipts/available`, `/attach-numbers` & `/receipts` | Permitted Accessors | Search available receipts, attach receipts to File (`receiptIds`, required `remark`/`remarks`), list TOC attachments, or detach |
| `POST` / `GET` / `PATCH` / `DELETE` | `/api/documents/:id/remarks*` | Permitted (`canRemark` / `canView`) | Document remarks CRUD |
| `POST` / `GET` / `PATCH` / `DELETE` | `/api/documents/:id/stickies*` | Permitted (`canUseStickyNotes`) / Admin (`approve`) | Sticky notes (green/yellow) with edit, approval & send lock |
| `POST` / `PATCH` / `GET` | `/api/documents/:id/signatures*` | Permitted / Admin (`review`) | Digital signature OTP request, OTP verify, and admin review |
| `POST` / `GET` / `PATCH` / `DELETE` | `/api/documents/:id/files*` | `canUploadDocuments` / `canView` / Admin | Multi-file attachments upload, inspect, review, delete |
| `POST` / `GET` / `PATCH` | `/api/documents/:id/replicas*` & `/api/documents/replicas/:replicaId/review` | `canCreateReplica` / Admin | Suggest document revisions & review replicas |
| `PATCH` / `DELETE` | `/api/documents/:id/withdraw`, `/archive` (`/preserve`), `/my-access`, `/department`, `/permanent` | Role & Permission scoped | Withdraw, preserve, partial self/dept delete, or Super Admin permanent purge |
| `GET` | `/api/documents/:id/logs` | `canViewMyFiles` + `canView` | Per-document auto-recorded audit history |

### Supporting Modules
| Base Path | Endpoints | Access | Purpose |
| :--- | :--- | :--- | :--- |
| `/api/receipts` | `POST /`, `GET /`, `GET /admin`, `GET /:id`, `POST /:id/forward`, `POST /:id/create-file`, `PATCH /:id/close` | Authenticated (`GET /admin`: Admins only) | Diarize Receipts (Dak), Inbox/Created/Sent search, role-scoped admin listing, forward & convert to File |
| `/api/document-options` | `GET /` (`?optionType=...&mainCategory=...`) | **Public** | Static `{ name, value }` enums (`language`, `forms_of_communication`, `delivery_mode`, `mode`, `sender_type`, `vip`, `main_category`, `sub_category`, `priority`, `forward_action`) |
| `/api/document-statuses` | `GET /`, `GET /document/:documentId` | Authenticated + Document access | Aggregated workflow status list & per-document timeline from `DocumentForward` (`draft`, `sent`, `resend`, `receive`, `recalled`) |
| `/api/stickies` | `POST /`, `GET /document/:documentId`, `PATCH /:id`, `PATCH /:id/approve`, `DELETE /:id` | `canUseStickyNotes` / `canViewMyFiles` | Standalone document sticky notes (locked after file send) |
| `/api/virtual-stickies` | `POST /`, `GET /`, `GET /:noteId`, `PATCH /:noteId`, `DELETE /:noteId` (and `/api/documents/:id/virtual-stickies`) | Authenticated | Personal color-coded pinned virtual sticky notes |
| `/api/notifications` | `GET /my`, `GET /counts`, `PATCH /mark-all-read`, `GET /`, `POST /`, `GET /:id`, `PATCH /:id/read`, `PATCH/DELETE /:id` | `canViewNotifications` / `canManageReminders` | Broadcast/targeted notifications & read receipts |
| `/api/user-status` | `POST /break/start`, `POST /break/resume`, `GET /timeline` (supports admin `?userId=`), `GET /team`, `GET /users/:userId/summary` | Authenticated / Admins (`team`, `users/:userId/summary`, `?userId=`) | Live break timer, chronological timeline, team status, and category summaries |

---

## Pagination & Query Parameters

List endpoints accept `page` and `pageSize` (or `limit`):

```http
GET /api/documents?page=1&pageSize=10
```

```json
{
  "success": true,
  "total": 45,
  "page": 1,
  "pageSize": 10,
  "totalPages": 5,
  "data": []
}
```

---

## Available Scripts

- **`npm run dev`**: Starts development server with `nodemon`.
- **`npm start`**: Starts production server (`node src/server.js`).
- **`npm test`**: Runs unit tests (`NODE_ENV=test node --test`).
