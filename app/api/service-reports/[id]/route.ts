import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import type {
  RowDataPacket,
  ResultSetHeader,
  PoolConnection,
} from "mysql2/promise";
import { getDatabase } from "@/lib/db";
import {
  attachEvidenceFiles,
  collectLocalEvidenceFileIds,
} from "@/lib/report-files";
import { unlink } from "node:fs/promises";
import * as path from "node:path";

const EMPLOYEE_COOKIE = "auditdesk_session";
const ADMIN_COOKIE = "auditdesk_admin_session";

type RouteContext = {
  params: Promise<{ id: string }>;
};
type AttachedFileRow = RowDataPacket & {
  id: string;
  storage_name: string;
};

type ReportRow = RowDataPacket & {
  id: string;
  employee_id: string;
  employee_name: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_address: string | null;
  customer_gst_no: string | null;
  customer_contact_number: string | null;
  template_id: string | null;
  template_snapshot: unknown;
  form_data: unknown;
  evidence: unknown;
  signatures: unknown;
  status: string;
  created_at: string | Date;
  updated_at: string | Date;
  submitted_at: string | Date | null;
};
type RemovedEvidenceFileRow = RowDataPacket & {
  id: string;
  storage_name: string;
};

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET;

  if (!secret) {
    throw new Error("AUTH_SECRET is not configured");
  }

  return new TextEncoder().encode(secret);
}

function parseJson(value: unknown, fallback: unknown = {}) {
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  return value ?? fallback;
}

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = parseJson(value, {});

  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function isEnabled(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function toIsoString(value: string | Date | null | undefined) {
  if (value == null) return null;

  if (value instanceof Date) {
    return value.toISOString();
  }

  return String(value);
}

function mapServiceReport(row: ReportRow) {
  const snapshot = parseObject(row.template_snapshot);

  const template =
    Object.keys(snapshot).length > 0
      ? snapshot
      : {
          id: row.template_id || "service-report",
          type: "SERVICE_REPORT",
          title: "Equipment Service & Maintenance Report",
          sections: [],
        };

  return {
    id: String(row.id),
    employeeId: String(row.employee_id),
    employeeName: String(row.employee_name),
    customerId: row.customer_id == null ? null : String(row.customer_id),
    customerName: row.customer_name,
    customerAddress: row.customer_address,
    customerGstNo:
      row.customer_gst_no == null ? null : String(row.customer_gst_no),

    customerContactNumber:
      row.customer_contact_number == null
        ? null
        : String(row.customer_contact_number),
    templateId: String(row.template_id || "service-report"),
    templateSnapshot: template,
    template,
    formData: parseObject(row.form_data),
    evidence: parseObject(row.evidence),
    signatures: parseObject(row.signatures),
    status: String(row.status || "").toUpperCase(),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    submittedAt: toIsoString(row.submitted_at),
  };
}

async function getAccessContext() {
  const cookieStore = await cookies();

  const adminToken = cookieStore.get(ADMIN_COOKIE)?.value;
  const employeeToken = cookieStore.get(EMPLOYEE_COOKIE)?.value;

  if (adminToken) {
    try {
      const { payload } = await jwtVerify(adminToken, getAuthSecret());

      if (!payload.id || payload.role !== "admin") {
        return {
          error: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
        };
      }

      return { role: "admin" as const };
    } catch {
      return {
        error: NextResponse.json(
          { error: "Invalid or expired admin session." },
          { status: 401 },
        ),
      };
    }
  }

  if (!employeeToken) {
    return {
      error: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 },
      ),
    };
  }

  let payload;

  try {
    const result = await jwtVerify(employeeToken, getAuthSecret());

    payload = result.payload;
  } catch {
    return {
      error: NextResponse.json(
        { error: "Invalid or expired employee session." },
        { status: 401 },
      ),
    };
  }

  if (!payload.id || payload.role !== "auditor") {
    return {
      error: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
    };
  }

  const db = getDatabase();

  const [employees] = await db.execute<RowDataPacket[]>(
    `SELECT id, role, is_active, can_access_service_report
     FROM employees
     WHERE id = ?
     LIMIT 1`,
    [String(payload.id)],
  );

  const employee = employees[0];

  if (
    !employee ||
    !isEnabled(employee.is_active) ||
    employee.role !== "auditor"
  ) {
    return {
      error: NextResponse.json(
        {
          error: "Your employee account is inactive or unauthorized.",
        },
        { status: 403 },
      ),
    };
  }

  if (!isEnabled(employee.can_access_service_report)) {
    return {
      error: NextResponse.json(
        {
          error: "You do not have permission to access service reports.",
        },
        { status: 403 },
      ),
    };
  }

  return {
    role: "auditor" as const,
    employeeId: String(employee.id),
  };
}

// const REPORT_SELECT = `
//   SELECT
//     id,
//     employee_id,
//     employee_name,
//     customer_id,
//     customer_name,
//     customer_address,
//     template_id,
//     template_snapshot,
//     form_data,
//     evidence,
//     signatures,
//     status,
//     created_at,
//     updated_at,
//     submitted_at
//   FROM service_reports
// `;
const REPORT_SELECT = `
  SELECT
    id,
    employee_id,
    employee_name,
    customer_id,
    customer_name,
    customer_address,
    customer_gst_no,
    customer_contact_number,
    template_id,
    template_snapshot,
    form_data,
    evidence,
    signatures,
    status,
    created_at,
    updated_at,
    submitted_at
  FROM service_reports
`;
/**
 * GET /api/service-reports/[id]
 */
export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const { id } = await params;
    const access = await getAccessContext();

    if (access.error) return access.error;

    const db = getDatabase();

    const [rows] = await db.execute<ReportRow[]>(
      `${REPORT_SELECT} WHERE id = ? LIMIT 1`,
      [id],
    );

    const report = rows[0];

    if (!report) {
      return NextResponse.json(
        { error: "Service report not found." },
        { status: 404 },
      );
    }

    if (access.role === "auditor" && report.employee_id !== access.employeeId) {
      return NextResponse.json(
        {
          error: "You cannot access another employee's service report.",
        },
        { status: 403 },
      );
    }

    return NextResponse.json(mapServiceReport(report));
  } catch (error) {
    console.error("Get service report error:", error);

    return NextResponse.json(
      { error: "Failed to get service report." },
      { status: 500 },
    );
  }
}

/**
 * PUT /api/service-reports/[id]
 *
 * Admin: may edit report data while preserving ownership,
 * customer details, template, signatures when omitted, and status.
 *
 * Employee: may edit only their own DRAFT reports.
 */

/**
 * PUT /api/service-reports/[id]
 *
 * Admin:
 * - May edit report data on DRAFT and COMPLETED reports.
 * - Cannot attach new evidence to COMPLETED reports.
 *
 * Employee:
 * - May edit only their own DRAFT reports.
 * - May attach their own temporary evidence.
 *
 * Evidence attachment and report update happen in one transaction.
 */
export async function PUT(request: Request, { params }: RouteContext) {
  let connection: Awaited<
    ReturnType<ReturnType<typeof getDatabase>["getConnection"]>
  > | null = null;
  let removedEvidenceFiles: RemovedEvidenceFileRow[] = [];
  try {
    const { id } = await params;
    const access = await getAccessContext();

    if (access.error) return access.error;

    // Validate request JSON.
    let body: Record<string, unknown>;

    try {
      const parsed: unknown = await request.json();

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Request body must be a JSON object." },
          { status: 400 },
        );
      }

      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 },
      );
    }

    const db = getDatabase();
    connection = await db.getConnection();

    await connection.beginTransaction();

    // Lock the report so concurrent updates cannot bypass
    // the DRAFT/COMPLETED evidence restrictions.
    const [rows] = await connection.execute<ReportRow[]>(
      `${REPORT_SELECT}
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [id],
    );

    const existing = rows[0];

    if (!existing) {
      await connection.rollback();

      return NextResponse.json(
        { error: "Service report not found." },
        { status: 404 },
      );
    }

    const existingStatus = String(existing.status).toUpperCase();
    const isAdmin = access.role === "admin";

    // Employees can only access their own reports.
    if (
      access.role === "auditor" &&
      existing.employee_id !== access.employeeId
    ) {
      await connection.rollback();

      return NextResponse.json(
        {
          error: "You cannot edit another employee's service report.",
        },
        { status: 403 },
      );
    }

    // Employees can only edit DRAFT reports.
    if (access.role === "auditor" && existingStatus !== "DRAFT") {
      await connection.rollback();

      return NextResponse.json(
        {
          error: "Only draft service reports can be edited by employees.",
        },
        { status: 403 },
      );
    }

    // Preserve stored data when a property is omitted.
    const formData =
      body.formData === undefined
        ? parseObject(existing.form_data)
        : parseObject(body.formData);

    const evidence =
      body.evidence === undefined
        ? parseObject(existing.evidence)
        : parseObject(body.evidence);

    const signatures =
      body.signatures === undefined
        ? parseObject(existing.signatures)
        : parseObject(body.signatures);

    // Lock and retrieve all currently attached local evidence files.
    const [previousFiles] = await connection.execute<RemovedEvidenceFileRow[]>(
      `SELECT id, storage_name
     FROM report_files
     WHERE report_type = 'service'
       AND report_id = ?
       AND status = 'ATTACHED'
     FOR UPDATE`,
      [id],
    );

    // Collect local evidence IDs referenced by the submitted evidence.
    const submittedFileIds = collectLocalEvidenceFileIds(evidence);

    // Attach temporary local evidence files.
    // For COMPLETED reports, only previously attached files
    // belonging to this same report are accepted.
    await attachEvidenceFiles(connection, {
      evidence,
      reportType: "service",
      reportId: id,
      uploaderRole: access.role,
      uploaderId: access.role === "admin" ? "ADMIN" : access.employeeId,
      allowNewFiles: existingStatus === "DRAFT",
    });
    // Identify previously attached files that are no longer referenced.
    removedEvidenceFiles = previousFiles.filter(
      (file) => !submittedFileIds.has(file.id.toLowerCase()),
    );

    console.log(
      `[Service Report] Report ${id}: ${removedEvidenceFiles.length} evidence file(s) removed from the draft.`,
    );
    // Update the report within the same transaction.
    const [result] = await connection.execute<ResultSetHeader>(
      `UPDATE service_reports
       SET
         form_data = ?,
         evidence = ?,
         signatures = ?,
         updated_at = UTC_TIMESTAMP(3)
       WHERE id = ?`,
      [
        JSON.stringify(formData),
        JSON.stringify(evidence),
        JSON.stringify(signatures),
        id,
      ],
    );

    if (result.affectedRows !== 1) {
      throw new Error("Service report update failed.");
    }

    // Retrieve the updated report before committing.
    const [updatedRows] = await connection.execute<ReportRow[]>(
      `${REPORT_SELECT}
       WHERE id = ?
       LIMIT 1`,
      [id],
    );

    if (!updatedRows[0]) {
      throw new Error("Updated service report could not be retrieved.");
    }

    await connection.commit();
    // Release the transaction connection before filesystem cleanup.
    connection.release();
    connection = null;

    // Clean up evidence removed from the saved draft.
    let deletedEvidenceFiles = 0;
    let evidenceCleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error(
        "[Service Report] UPLOAD_DIR is missing or is not an absolute path.",
      );

      evidenceCleanupPending = removedEvidenceFiles.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of removedEvidenceFiles) {
        console.log(
          `[Service Report] Removing evidence no longer used by report ${id}: ${file.storage_name} (ID: ${file.id}).`,
        );

        try {
          if (
            !file.storage_name ||
            path.basename(file.storage_name) !== file.storage_name
          ) {
            throw new Error(
              `Invalid storage path for evidence file ${file.id}`,
            );
          }

          const filePath = path.resolve(resolvedUploadDir, file.storage_name);

          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error(`Evidence file is outside UPLOAD_DIR: ${file.id}`);
          }

          try {
            await unlink(filePath);

            console.log(
              `[Service Report] Physical evidence file deleted: ${file.storage_name}.`,
            );
          } catch (error) {
            const isMissingFile =
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              (error as NodeJS.ErrnoException).code === "ENOENT";

            if (!isMissingFile) {
              throw error;
            }

            console.warn(
              `[Service Report] Evidence file already missing: ${file.storage_name}.`,
            );
          }

          // Delete metadata only after the physical file is gone.
          const [metadataResult] = await db.execute<ResultSetHeader>(
            `DELETE FROM report_files
           WHERE id = ?
             AND report_type = 'service'
             AND report_id = ?
             AND status = 'ATTACHED'`,
            [file.id, id],
          );

          if (metadataResult.affectedRows > 0) {
            deletedEvidenceFiles++;

            console.log(
              `[Service Report] Evidence metadata deleted: ${file.storage_name}.`,
            );
          } else {
            evidenceCleanupPending++;

            console.warn(
              `[Service Report] Evidence metadata was not deleted: ${file.storage_name}.`,
            );
          }
        } catch (error) {
          evidenceCleanupPending++;

          console.error(
            `[Service Report] Failed to remove evidence ${file.storage_name}:`,
            error,
          );
        }
      }
    }

    console.log(
      `[Service Report] Evidence cleanup completed for ${id}. Deleted: ${deletedEvidenceFiles}, pending: ${evidenceCleanupPending}.`,
    );

    // return NextResponse.json(mapServiceReport(updatedRows[0]));
    return NextResponse.json({
      ...mapServiceReport(updatedRows[0]),
      evidenceCleanup: {
        deleted: deletedEvidenceFiles,
        pending: evidenceCleanupPending,
      },
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Service report rollback error:", rollbackError);
      }
    }

    console.error("Update service report error:", error);

    return NextResponse.json(
      { error: "Failed to update service report." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}

/**
 * DELETE /api/service-reports/[id]
 *
 * Only DRAFT reports can be deleted.
 * Employees may delete only their own drafts.
 *
 * Deletes:
 * 1. Service report database record.
 * 2. Physical image/video evidence files.
 * 3. Corresponding report_files metadata.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  let connection: PoolConnection | undefined;
  let transactionStarted = false;

  try {
    const { id } = await params;
    const access = await getAccessContext();

    if (access.error) return access.error;

    const db = getDatabase();

    connection = await db.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock the report to prevent concurrent updates or deletion.
    const [rows] = await connection.execute<
      (RowDataPacket & {
        id: string;
        employee_id: string;
        status: string;
      })[]
    >(
      `SELECT id, employee_id, status
       FROM service_reports
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [id],
    );

    const report = rows[0];

    if (!report) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        { error: "Service report not found." },
        { status: 404 },
      );
    }

    // Employees can delete only their own reports.
    if (
      access.role === "auditor" &&
      String(report.employee_id) !== access.employeeId
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "You cannot delete another employee's service report.",
        },
        { status: 403 },
      );
    }

    // Only drafts can be deleted.
    if (String(report.status).toUpperCase() !== "DRAFT") {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Only draft service reports can be deleted.",
        },
        { status: 403 },
      );
    }

    // Get all locally stored evidence files attached to this report.
    const [files] = await connection.execute<AttachedFileRow[]>(
      `SELECT id, storage_name
       FROM report_files
       WHERE report_type = 'service'
         AND report_id = ?
         AND status = 'ATTACHED'
       FOR UPDATE`,
      [id],
    );

    console.log(
      `[Service Report] Deleting report ${id}. Found ${files.length} attached evidence file(s).`,
    );

    // Delete the draft report inside the transaction.
    const whereClause =
      access.role === "admin"
        ? "id = ? AND UPPER(status) = 'DRAFT'"
        : "id = ? AND employee_id = ? AND UPPER(status) = 'DRAFT'";

    const queryParams =
      access.role === "admin" ? [id] : [id, access.employeeId];

    const [deleteResult] = await connection.execute<ResultSetHeader>(
      `DELETE FROM service_reports
         WHERE ${whereClause}`,
      queryParams,
    );

    if (deleteResult.affectedRows === 0) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Draft service report could not be deleted.",
        },
        { status: 409 },
      );
    }

    await connection.commit();
    transactionStarted = false;

    console.log(
      `[Service Report] Report ${id} deleted from database successfully.`,
    );

    // Release the database connection before filesystem cleanup.
    connection.release();
    connection = undefined;

    // Delete physical files first, then their metadata.
    let deletedFiles = 0;
    let cleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error(
        "[Service Report] UPLOAD_DIR is missing or is not an absolute path.",
      );

      cleanupPending = files.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of files) {
        console.log(
          `[Service Report] Processing file: ${file.storage_name} (ID: ${file.id}).`,
        );

        try {
          // Prevent path traversal and allow only files directly
          // inside the configured upload directory.
          if (
            !file.storage_name ||
            path.basename(file.storage_name) !== file.storage_name
          ) {
            throw new Error(`Invalid storage path for report file ${file.id}`);
          }

          const filePath = path.resolve(resolvedUploadDir, file.storage_name);

          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error(`File path is outside UPLOAD_DIR: ${file.id}`);
          }

          try {
            await unlink(filePath);

            console.log(
              `[Service Report] Physical file deleted: ${file.storage_name}.`,
            );
          } catch (error) {
            const isMissingFile =
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              (error as NodeJS.ErrnoException).code === "ENOENT";

            // A file that is already missing is effectively deleted.
            if (!isMissingFile) {
              throw error;
            }

            console.warn(
              `[Service Report] Physical file already missing: ${file.storage_name}.`,
            );
          }

          // Delete metadata only after the physical file is gone
          // or confirmed to be already missing.
          const [metadataResult] = await db.execute<ResultSetHeader>(
            `DELETE FROM report_files
               WHERE id = ?
                 AND report_type = 'service'
                 AND report_id = ?
                 AND status = 'ATTACHED'`,
            [file.id, id],
          );

          if (metadataResult.affectedRows > 0) {
            deletedFiles++;

            console.log(
              `[Service Report] Metadata deleted for: ${file.storage_name}.`,
            );
          } else {
            cleanupPending++;

            console.warn(
              `[Service Report] Metadata row was not deleted for: ${file.storage_name}.`,
            );
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            `[Service Report] Failed to clean up file ${file.storage_name} (ID: ${file.id}):`,
            error,
          );
        }
      }
    }

    console.log(
      `[Service Report] Cleanup completed for ${id}. Metadata rows deleted: ${deletedFiles}, pending cleanup: ${cleanupPending}.`,
    );

    return NextResponse.json({
      success: true,
      message: "Draft service report deleted successfully.",
      deletedFiles,
      cleanupPending,
    });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Service Report delete rollback error:", rollbackError);
      }
    }

    console.error("Delete service report error:", error);

    return NextResponse.json(
      { error: "Failed to delete service report." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}
