import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import type {
  ResultSetHeader,
  RowDataPacket,
  PoolConnection,
} from "mysql2/promise";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { getDatabase } from "@/lib/db";

import {
  attachEvidenceFiles,
  collectLocalEvidenceFileIds,
} from "@/lib/report-files";
const EMPLOYEE_COOKIE = "auditdesk_session";
const ADMIN_COOKIE = "auditdesk_admin_session";

type RouteContext = {
  params: Promise<{ id: string }>;
};
type RemovedEvidenceFileRow = RowDataPacket & {
  id: string;
  storage_name: string;
};

type AccessContext =
  | { role: "admin" }
  | { role: "auditor"; employeeId: string }
  | { error: Response };
type AttachedFileRow = RowDataPacket & {
  id: string;
  storage_name: string;
};

type ReportRow = RowDataPacket & {
  id: string;
  employee_id: string;
  employee_name: string;
  template_id: string | null;
  template_snapshot: unknown;
  customer_id: string | null;
  customer_name: string | null;
  customer_address: string | null;
  customer_gst_no: string | null;
  customer_contact_number: string | null;
  form_data: unknown;
  evidence: unknown;
  signatures: unknown;
  status: string;
  created_at: string | Date | null;
  updated_at: string | Date | null;
  submitted_at: string | Date | null;
};

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET;

  if (!secret) {
    throw new Error("AUTH_SECRET is not configured");
  }

  return new TextEncoder().encode(secret);
}

function isEnabled(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Invalid or empty JSON falls back to an empty object.
    }
  }

  return {};
}

function toIsoString(value: unknown): string | null {
  if (value == null) return null;

  const date = value instanceof Date ? value : new Date(String(value));

  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function mapDailyAccentReport(row: ReportRow) {
  const templateSnapshot = parseObject(row.template_snapshot);

  const template =
    Object.keys(templateSnapshot).length > 0
      ? templateSnapshot
      : {
          id: row.template_id || "daily-accent-report",
          type: "DAILY_ACCENT_REPORT",
          title: "Daily Accent Report",
          sections: [],
        };

  return {
    id: String(row.id),
    employeeId: String(row.employee_id),
    employeeName: String(row.employee_name),

    customerId: row.customer_id == null ? null : String(row.customer_id),

    customerName: row.customer_name == null ? null : String(row.customer_name),

    customerAddress:
      row.customer_address == null ? null : String(row.customer_address),
    customerGstNo:
      row.customer_gst_no == null ? null : String(row.customer_gst_no),

    customerContactNumber:
      row.customer_contact_number == null
        ? null
        : String(row.customer_contact_number),

    templateId: String(row.template_id || "daily-accent-report"),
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

// const REPORT_COLUMNS = `
//   id,
//   employee_id,
//   employee_name,
//   template_id,
//   template_snapshot,
//   customer_id,
//   customer_name,
//   customer_address,
//   form_data,
//   evidence,
//   signatures,
//   status,
//   created_at,
//   updated_at,
//   submitted_at
// `;
const REPORT_COLUMNS = `
  id,
  employee_id,
  employee_name,
  template_id,
  template_snapshot,
  customer_id,
  customer_name,
  customer_address,
  customer_gst_no,
  customer_contact_number,
  form_data,
  evidence,
  signatures,
  status,
  created_at,
  updated_at,
  submitted_at
`;
async function getAccessContext(): Promise<AccessContext> {
  const cookieStore = await cookies();

  const adminToken = cookieStore.get(ADMIN_COOKIE)?.value;
  const employeeToken = cookieStore.get(EMPLOYEE_COOKIE)?.value;

  if (adminToken) {
    try {
      const { payload } = await jwtVerify(adminToken, getAuthSecret());

      if (payload.id !== "ADMIN" || payload.role !== "admin") {
        return {
          error: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
        };
      }

      return { role: "admin" };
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
    `SELECT id, role, is_active, can_access_daily_accent_report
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

  if (!isEnabled(employee.can_access_daily_accent_report)) {
    return {
      error: NextResponse.json(
        {
          error: "You do not have permission to access Daily Accent Reports.",
        },
        { status: 403 },
      ),
    };
  }

  return {
    role: "auditor",
    employeeId: String(employee.id),
  };
}

// ----------------------------------------------------
// GET /api/daily-accent-reports/[id]
// ----------------------------------------------------

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const { id } = await params;
    const access = await getAccessContext();

    if ("error" in access) return access.error;

    const db = getDatabase();

    const [rows] = await db.execute<ReportRow[]>(
      `SELECT ${REPORT_COLUMNS}
       FROM daily_accent_reports
       WHERE id = ?
       LIMIT 1`,
      [id],
    );

    const report = rows[0];

    if (!report) {
      return NextResponse.json(
        { error: "Daily Accent Report not found." },
        { status: 404 },
      );
    }

    if (
      access.role === "auditor" &&
      String(report.employee_id) !== access.employeeId
    ) {
      return NextResponse.json(
        {
          error: "You cannot access another employee's Daily Accent Report.",
        },
        { status: 403 },
      );
    }

    return NextResponse.json(mapDailyAccentReport(report));
  } catch (error) {
    console.error("Get Daily Accent Report error:", error);

    return NextResponse.json(
      { error: "Failed to get Daily Accent Report." },
      { status: 500 },
    );
  }
}

// ----------------------------------------------------
// PUT /api/daily-accent-reports/[id]
//
// Admin: edit report data without changing its identity,
// customer, template, ownership, or status.
// Employee: edit only their own drafts.
// ----------------------------------------------------


export async function PUT(request: Request, { params }: RouteContext) {
  let connection: PoolConnection | undefined;
  let transactionStarted = false;

  let removedEvidenceFiles: RemovedEvidenceFileRow[] = [];

  try {
    const { id } = await params;
    const access = await getAccessContext();

    if ("error" in access) return access.error;

    // -----------------------------------------------
    // REQUEST BODY
    // -----------------------------------------------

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

    // -----------------------------------------------
    // DATABASE TRANSACTION
    // -----------------------------------------------

    const db = getDatabase();
    connection = await db.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock the report to prevent concurrent updates.
    const [rows] = await connection.execute<ReportRow[]>(
      `SELECT ${REPORT_COLUMNS}
       FROM daily_accent_reports
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [id],
    );

    const existing = rows[0];

    if (!existing) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        { error: "Daily Accent Report not found." },
        { status: 404 },
      );
    }

    // -----------------------------------------------
    // ACCESS VALIDATION
    // -----------------------------------------------

    const existingStatus = String(existing.status).toUpperCase();

    if (
      access.role === "auditor" &&
      String(existing.employee_id) !== access.employeeId
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "You cannot edit another employee's Daily Accent Report.",
        },
        { status: 403 },
      );
    }

    if (access.role === "auditor" && existingStatus !== "DRAFT") {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Only draft Daily Accent Reports can be edited by employees.",
        },
        { status: 403 },
      );
    }

    // -----------------------------------------------
    // PRESERVE OMITTED DATA
    // -----------------------------------------------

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

    // -----------------------------------------------
    // FIND PREVIOUSLY ATTACHED LOCAL EVIDENCE FILES
    // -----------------------------------------------

    const [previousFiles] =
      await connection.execute<RemovedEvidenceFileRow[]>(
        `SELECT id, storage_name
         FROM report_files
         WHERE report_type = 'daily_accent'
           AND report_id = ?
           AND status = 'ATTACHED'
         FOR UPDATE`,
        [id],
      );

    // -----------------------------------------------
    // COLLECT SUBMITTED EVIDENCE FILE IDS
    // -----------------------------------------------

    const submittedFileIds =
      collectLocalEvidenceFileIds(evidence);

    // -----------------------------------------------
    // ATTACH NEW EVIDENCE FILES
    // -----------------------------------------------

    await attachEvidenceFiles(connection, {
      evidence,
      reportType: "daily_accent",
      reportId: id,
      uploaderRole: access.role,
      uploaderId:
        access.role === "admin" ? "ADMIN" : access.employeeId,
      allowNewFiles: existingStatus === "DRAFT",
    });

    // -----------------------------------------------
    // IDENTIFY REMOVED EVIDENCE FILES
    // -----------------------------------------------

    removedEvidenceFiles = previousFiles.filter(
      (file) =>
        !submittedFileIds.has(file.id.toLowerCase()),
    );

    console.log(
      `[Daily Accent Report] Report ${id}: found ${removedEvidenceFiles.length} removed evidence file(s).`,
    );

    // -----------------------------------------------
    // UPDATE REPORT
    // -----------------------------------------------

    await connection.execute<ResultSetHeader>(
      `UPDATE daily_accent_reports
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

    // -----------------------------------------------
    // READ UPDATED REPORT
    // -----------------------------------------------

    const [updatedRows] = await connection.execute<ReportRow[]>(
      `SELECT ${REPORT_COLUMNS}
       FROM daily_accent_reports
       WHERE id = ?
       LIMIT 1`,
      [id],
    );

    if (!updatedRows[0]) {
      throw new Error(
        "Daily Accent Report could not be reloaded after update.",
      );
    }

    const updatedReport = mapDailyAccentReport(updatedRows[0]);

    // -----------------------------------------------
    // COMMIT TRANSACTION
    // -----------------------------------------------

    await connection.commit();
    transactionStarted = false;

    console.log(
      `[Daily Accent Report] Report ${id} updated successfully.`,
    );

    // Release connection before filesystem cleanup.
    connection.release();
    connection = undefined;

    // -----------------------------------------------
    // CLEAN UP REMOVED EVIDENCE FILES
    // -----------------------------------------------

    let deletedFiles = 0;
    let cleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error(
        "[Daily Accent Report] UPLOAD_DIR is missing or is not an absolute path.",
      );

      cleanupPending = removedEvidenceFiles.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of removedEvidenceFiles) {
        const fileName = file.storage_name;

        console.log(
          `[Daily Accent Report] Processing removed file: ${fileName} (ID: ${file.id}).`,
        );

        try {
          // Validate storage filename.
          if (
            !fileName ||
            fileName !== path.basename(fileName) ||
            fileName === "." ||
            fileName === ".."
          ) {
            throw new Error(
              `Invalid storage filename for report file ${file.id}`,
            );
          }

          const filePath = path.resolve(
            resolvedUploadDir,
            fileName,
          );

          // Only allow files directly inside UPLOAD_DIR.
          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error(
              `Invalid storage path for report file ${file.id}`,
            );
          }

          let physicalFileDeleted = false;

          try {
            await unlink(filePath);
            physicalFileDeleted = true;

            console.log(
              `[Daily Accent Report] Physical file deleted: ${fileName}.`,
            );
          } catch (error) {
            const isMissingFile =
              error instanceof Error &&
              (error as NodeJS.ErrnoException).code === "ENOENT";

            if (!isMissingFile) {
              throw error;
            }

            console.warn(
              `[Daily Accent Report] Physical file already missing: ${fileName}.`,
            );
          }

          // Delete metadata only after physical file is gone.
          const [metadataResult] =
            await db.execute<ResultSetHeader>(
              `DELETE FROM report_files
               WHERE id = ?
                 AND report_type = 'daily_accent'
                 AND report_id = ?
                 AND status = 'ATTACHED'`,
              [file.id, id],
            );

          if (metadataResult.affectedRows > 0) {
            deletedFiles++;

            console.log(
              `[Daily Accent Report] Metadata deleted for: ${fileName}.`,
            );
          } else {
            cleanupPending++;

            console.warn(
              `[Daily Accent Report] Metadata row was not deleted for: ${fileName}.`,
            );
          }

          if (!physicalFileDeleted) {
            console.log(
              `[Daily Accent Report] Missing physical file handled successfully: ${fileName}.`,
            );
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            `[Daily Accent Report] Failed to clean up removed file: ${fileName} (ID: ${file.id}).`,
            error,
          );
        }
      }
    }

    console.log(
      `[Daily Accent Report] Evidence cleanup completed for ${id}. Metadata rows deleted: ${deletedFiles}, pending cleanup: ${cleanupPending}.`,
    );

    // -----------------------------------------------
    // RESPONSE
    // -----------------------------------------------

    return NextResponse.json({
      ...updatedReport,
      evidenceCleanup: {
        deleted: deletedFiles,
        pending: cleanupPending,
      },
    });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error(
          "Daily Accent Report rollback error:",
          rollbackError,
        );
      }
    }

    console.error("Update Daily Accent Report error:", error);

    return NextResponse.json(
      { error: "Failed to update Daily Accent Report." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}


// export async function PUT(request: Request, { params }: RouteContext) {
//   let connection: PoolConnection | undefined;
//   let transactionStarted = false;

//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if ("error" in access) return access.error;

//     let body: Record<string, unknown>;

//     try {
//       const parsed: unknown = await request.json();

//       if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
//         return NextResponse.json(
//           { error: "Request body must be a JSON object." },
//           { status: 400 },
//         );
//       }

//       body = parsed as Record<string, unknown>;
//     } catch {
//       return NextResponse.json(
//         { error: "Invalid JSON request body." },
//         { status: 400 },
//       );
//     }

//     const db = getDatabase();
//     connection = await db.getConnection();

//     await connection.beginTransaction();
//     transactionStarted = true;

//     // Lock the report to prevent concurrent updates.
//     const [rows] = await connection.execute<ReportRow[]>(
//       `SELECT ${REPORT_COLUMNS}
//        FROM daily_accent_reports
//        WHERE id = ?
//        LIMIT 1
//        FOR UPDATE`,
//       [id],
//     );

//     const existing = rows[0];

//     if (!existing) {
//       await connection.rollback();
//       transactionStarted = false;

//       return NextResponse.json(
//         { error: "Daily Accent Report not found." },
//         { status: 404 },
//       );
//     }

//     const existingStatus = String(existing.status).toUpperCase();

//     // Employees can edit only their own drafts.
//     if (
//       access.role === "auditor" &&
//       String(existing.employee_id) !== access.employeeId
//     ) {
//       await connection.rollback();
//       transactionStarted = false;

//       return NextResponse.json(
//         {
//           error: "You cannot edit another employee's Daily Accent Report.",
//         },
//         { status: 403 },
//       );
//     }

//     if (access.role === "auditor" && existingStatus !== "DRAFT") {
//       await connection.rollback();
//       transactionStarted = false;

//       return NextResponse.json(
//         {
//           error: "Only draft Daily Accent Reports can be edited by employees.",
//         },
//         { status: 403 },
//       );
//     }

//     // Preserve existing values if a property is omitted.
//     const formData =
//       body.formData === undefined
//         ? parseObject(existing.form_data)
//         : parseObject(body.formData);

//     const evidence =
//       body.evidence === undefined
//         ? parseObject(existing.evidence)
//         : parseObject(body.evidence);

//     const signatures =
//       body.signatures === undefined
//         ? parseObject(existing.signatures)
//         : parseObject(body.signatures);

//     // Attach newly uploaded local evidence files.
//     // Existing files already attached to this report remain valid.
//     await attachEvidenceFiles(connection, {
//       evidence,
//       reportType: "daily_accent",
//       reportId: id,
//       uploaderRole: access.role,
//       uploaderId: access.role === "admin" ? "ADMIN" : access.employeeId,
//       allowNewFiles: existingStatus === "DRAFT",
//     });

//     await connection.execute<ResultSetHeader>(
//       `UPDATE daily_accent_reports
//        SET
//          form_data = ?,
//          evidence = ?,
//          signatures = ?,
//          updated_at = UTC_TIMESTAMP(3)
//        WHERE id = ?`,
//       [
//         JSON.stringify(formData),
//         JSON.stringify(evidence),
//         JSON.stringify(signatures),
//         id,
//       ],
//     );

//     const [updatedRows] = await connection.execute<ReportRow[]>(
//       `SELECT ${REPORT_COLUMNS}
//        FROM daily_accent_reports
//        WHERE id = ?
//        LIMIT 1`,
//       [id],
//     );

//     if (!updatedRows[0]) {
//       throw new Error(
//         "Daily Accent Report could not be reloaded after update.",
//       );
//     }

//     await connection.commit();
//     transactionStarted = false;

//     return NextResponse.json(mapDailyAccentReport(updatedRows[0]));
//   } catch (error) {
//     if (connection && transactionStarted) {
//       try {
//         await connection.rollback();
//       } catch (rollbackError) {
//         console.error("Daily Accent Report rollback error:", rollbackError);
//       }
//     }

//     console.error("Update Daily Accent Report error:", error);

//     return NextResponse.json(
//       { error: "Failed to update Daily Accent Report." },
//       { status: 500 },
//     );
//   } finally {
//     connection?.release();
//   }
// }

// ----------------------------------------------------
// DELETE /api/daily-accent-reports/[id]
//
// Only drafts can be deleted.
// ----------------------------------------------------


export async function DELETE(_request: Request, { params }: RouteContext) {
  let connection: PoolConnection | undefined;
  let transactionStarted = false;

  try {
    const { id } = await params;
    const access = await getAccessContext();

    if ("error" in access) return access.error;

    const db = getDatabase();
    connection = await db.getConnection();

    await connection.beginTransaction();
    transactionStarted = true;

    // Lock the report so it cannot be changed or deleted concurrently.
    const [rows] = await connection.execute<
      (RowDataPacket & {
        id: string;
        employee_id: string;
        status: string;
      })[]
    >(
      `SELECT id, employee_id, status
       FROM daily_accent_reports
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
        { error: "Daily Accent Report not found." },
        { status: 404 },
      );
    }

    if (
      access.role === "auditor" &&
      String(report.employee_id) !== access.employeeId
    ) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "You cannot delete another employee's Daily Accent Report.",
        },
        { status: 403 },
      );
    }

    if (String(report.status).toUpperCase() !== "DRAFT") {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Only draft Daily Accent Reports can be deleted.",
        },
        { status: 403 },
      );
    }

    // Get all locally stored evidence files attached to this report.
    const [files] = await connection.execute<AttachedFileRow[]>(
      `SELECT id, storage_name
       FROM report_files
       WHERE report_type = 'daily_accent'
         AND report_id = ?
         AND status = 'ATTACHED'
       FOR UPDATE`,
      [id],
    );

    // Delete the draft report inside the transaction.
    const whereClause =
      access.role === "admin"
        ? "id = ? AND UPPER(status) = 'DRAFT'"
        : "id = ? AND employee_id = ? AND UPPER(status) = 'DRAFT'";

    const queryParams =
      access.role === "admin" ? [id] : [id, access.employeeId];

    const [deleteResult] = await connection.execute<ResultSetHeader>(
      `DELETE FROM daily_accent_reports
       WHERE ${whereClause}`,
      queryParams,
    );

    if (deleteResult.affectedRows === 0) {
      await connection.rollback();
      transactionStarted = false;

      return NextResponse.json(
        {
          error: "Draft Daily Accent Report could not be deleted.",
        },
        { status: 403 },
      );
    }

    await connection.commit();
    transactionStarted = false;

    // The report is now deleted. Release the database connection
    // before performing filesystem cleanup.
    connection.release();
    connection = undefined;

    // Delete physical files first, then their metadata.
    // If file deletion fails, keep its metadata for later cleanup.
    let deletedFiles = 0;
    let cleanupPending = 0;

    const uploadDir = process.env.UPLOAD_DIR;

    if (!uploadDir || !path.isAbsolute(uploadDir)) {
      console.error("UPLOAD_DIR is missing or is not an absolute path.");
      cleanupPending = files.length;
    } else {
      const resolvedUploadDir = path.resolve(uploadDir);

      for (const file of files) {
        try {
          const filePath = path.resolve(
            resolvedUploadDir,
            file.storage_name,
          );

          // Only allow files directly inside UPLOAD_DIR.
          if (path.dirname(filePath) !== resolvedUploadDir) {
            throw new Error(
              `Invalid storage path for report file ${file.id}`,
            );
          }

          try {
            await unlink(filePath);
          } catch (error) {
            const isMissingFile =
              error instanceof Error &&
              "code" in error &&
              error.code === "ENOENT";

            // A missing physical file is already effectively deleted.
            if (!isMissingFile) {
              throw error;
            }
          }

          // Remove metadata only after the physical file is gone.
          const [metadataResult] = await db.execute<ResultSetHeader>(
            `DELETE FROM report_files
             WHERE id = ?
               AND report_type = 'daily_accent'
               AND report_id = ?
               AND status = 'ATTACHED'`,
            [file.id, id],
          );

          if (metadataResult.affectedRows > 0) {
            deletedFiles++;
          } else {
            cleanupPending++;
          }
        } catch (error) {
          cleanupPending++;

          console.error(
            `Failed to clean up Daily Accent Report file ${file.id}:`,
            error,
          );
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: "Draft Daily Accent Report deleted successfully.",
      deletedFiles,
      cleanupPending,
    });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error(
          "Daily Accent Report delete rollback error:",
          rollbackError,
        );
      }
    }

    console.error("Delete Daily Accent Report error:", error);

    return NextResponse.json(
      { error: "Failed to delete Daily Accent Report." },
      { status: 500 },
    );
  } finally {
    connection?.release();
  }
}

// export async function DELETE(_request: Request, { params }: RouteContext) {
//   try {
//     const { id } = await params;
//     const access = await getAccessContext();

//     if ("error" in access) return access.error;

//     const db = getDatabase();

//     const [rows] = await db.execute<
//       (RowDataPacket & {
//         id: string;
//         employee_id: string;
//         status: string;
//       })[]
//     >(
//       `SELECT id, employee_id, status
//        FROM daily_accent_reports
//        WHERE id = ?
//        LIMIT 1`,
//       [id],
//     );

//     const report = rows[0];

//     if (!report) {
//       return NextResponse.json(
//         { error: "Daily Accent Report not found." },
//         { status: 404 },
//       );
//     }

//     if (
//       access.role === "auditor" &&
//       String(report.employee_id) !== access.employeeId
//     ) {
//       return NextResponse.json(
//         {
//           error: "You cannot delete another employee's Daily Accent Report.",
//         },
//         { status: 403 },
//       );
//     }

//     if (String(report.status).toUpperCase() !== "DRAFT") {
//       return NextResponse.json(
//         {
//           error: "Only draft Daily Accent Reports can be deleted.",
//         },
//         { status: 403 },
//       );
//     }

//     const whereClause =
//       access.role === "admin"
//         ? "id = ? AND UPPER(status) = 'DRAFT'"
//         : "id = ? AND employee_id = ? AND UPPER(status) = 'DRAFT'";

//     const queryParams =
//       access.role === "admin" ? [id] : [id, access.employeeId];

//     const [deleteResult] = await db.execute<ResultSetHeader>(
//       `DELETE FROM daily_accent_reports
//        WHERE ${whereClause}`,
//       queryParams,
//     );

//     if (deleteResult.affectedRows === 0) {
//       return NextResponse.json(
//         {
//           error: "Draft Daily Accent Report could not be deleted.",
//         },
//         { status: 403 },
//       );
//     }

//     return NextResponse.json({
//       success: true,
//       message: "Draft Daily Accent Report deleted successfully.",
//     });
//   } catch (error) {
//     console.error("Delete Daily Accent Report error:", error);

//     return NextResponse.json(
//       { error: "Failed to delete Daily Accent Report." },
//       { status: 500 },
//     );
//   }
// }
