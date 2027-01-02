---
title: Tools Reference
description: Reference for commonly used tools in the Autotask MCP Server.
---

The Autotask MCP Server provides 161 tools. This reference lists commonly used tools by entity type.

## Connection

| Tool | Description |
|------|-------------|
| `autotask_test_connection` | Test the connection to the Autotask API |

## Companies

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_companies` | Search for companies | `searchTerm`, `isActive`, `page`, `pageSize` |
| `autotask_get_company` | Get one company by ID with all fields and picklist labels (classification, type) | `companyID` |
| `autotask_create_company` | Create a new company | `companyName` (required), `phone`, `companyType` |
| `autotask_update_company` | Update a company | `id` (required), any updatable field |

## Contacts

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_contacts` | Search for contacts | `searchTerm`, `companyID`, `isActive` |
| `autotask_create_contact` | Create a new contact under its company (`POST /Companies/{companyID}/Contacts`) | `firstName`, `lastName`, `companyID` (required), `isActive` (optional, defaults to true) |

## Tickets

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_tickets` | Search for tickets. `title` matches words in the title, `text` matches words in the title or description (each word must appear, any order, case-insensitive); `searchTerm` is a ticket number prefix only | `title`, `text`, `searchTerm`, `companyID`, `status`, `priority`, `queueID`, `assignedResourceID` |
| `autotask_get_ticket_details` | Get one ticket: description, status/priority/queue, company, contact, assignee, dates, linked configuration item, resolution, custom fields (UDFs) and recent notes, then the full ticket record as JSON | `ticketID` (required), `fullDetails` (untruncated description/resolution and all UDFs) |
| `autotask_create_ticket` | Create a new ticket | `title`, `companyID` (required), `priority`, `status`, `queueID`, `description` |
| `autotask_update_ticket` | Update a ticket. A company move sets the new company's default contract (or none) and removes the old company's contact; the result states old and new company, contract and queue | `ticketId` (required), `companyID`, `contractID`, `queueID`, `contactID`, `status`, `priority` |
| `autotask_merge_ticket` | Merge-equivalent (not Autotask's native merge): move the source to the target's company, copy its description, notes and file attachments to the target, then note and complete the source | `sourceTicketId`, `targetTicketId` (required), `noteType`, `publish` |
| `autotask_preview_ticket_merge` | Read-only: what `autotask_merge_ticket` would do, or why it would refuse | `sourceTicketId`, `targetTicketId` (required) |
| `autotask_get_company_default_contract` | A company's default contract and active contracts | `companyID` (required) |

## Time Entries

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_create_time_entry` | Log time against a ticket | `ticketID` (required), `hoursWorked` (required), `summaryNotes`, `internalNotes`, `dateWorked`, `resourceID` |
| `autotask_search_time_entries` | Search time entries. Each entry includes `summaryNotes` and `internalNotes` | `resourceId`, `ticketId`, `taskId`, `dateWorkedAfter`, `dateWorkedBefore`, `approvalStatus`, `billable` |

## Projects

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_projects` | Search for projects | `searchTerm`, `companyID`, `status` |
| `autotask_create_project` | Create a new project | `projectName`, `companyID` (required), `startDate` |

## Resources

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_resources` | Search for resources/technicians | `searchTerm`, `isActive` |

## Ticket Notes

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_get_ticket_note` | Get a specific ticket note | `ticketId`, `noteId` (both required) |
| `autotask_search_ticket_notes` | Search notes on a ticket (plain text only; empty notes are flagged `contentMayBeInlineOnly: true`) | `ticketId` (required) |
| `autotask_create_ticket_note` | Add a note to a ticket | `ticketId`, `title`, `description` (all required) |

## Project Notes

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_get_project_note` | Get a specific project note | `projectId`, `noteId` (both required) |
| `autotask_search_project_notes` | Search notes on a project | `projectId` (required) |
| `autotask_create_project_note` | Add a note to a project | `projectId`, `title`, `description` (all required) |

## Company Notes

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_get_company_note` | Get a specific company note | `companyId`, `noteId` (both required) |
| `autotask_search_company_notes` | Search notes on a company | `companyId` (required) |
| `autotask_create_company_note` | Add a note to a company | `companyID`, `description`, `actionType`, `assignedResourceID` (required); `title`, `startDateTime`, `endDateTime` (`startDateTime` defaults to now; `endDateTime` defaults to `startDateTime`) |

## Attachments

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_get_ticket_attachment` | Get a ticket attachment | `ticketId`, `attachmentId` (both required) |
| `autotask_search_ticket_attachments` | Search attachments on a ticket | `ticketId` (required) |
| `autotask_get_ticket_note_attachment` | Get a file uploaded as an attachment to a ticket note (inline pasted images are not retrievable) | `ticketNoteId`, `attachmentId` (both required) |
| `autotask_search_ticket_note_attachments` | Search attachments on a ticket note | `ticketNoteId` (required) |
| `autotask_add_attachments` | Write. Upload 1 to 10 files to a ticket, ticket note or time entry, each its own attachment (3 MB per file, 5,000,000 bytes per call; not idempotent) | `parentType` (`ticket`, `ticket_note`, `time_entry`), `parentId`, `files` (`title`, `data` base64; optional `fullPath`, `contentType`), all required; `publish` (1 all users, default; 2 internal only) |

## Financial

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_get_expense_report` | Get an expense report | `id` (required) |
| `autotask_search_expense_reports` | Search expense reports | `submitterID` |
| `autotask_create_expense_report` | Create an expense report | `name`, `submitterID` (required) |
| `autotask_get_quote` | Get a quote | `id` (required) |
| `autotask_search_quotes` | Search quotes | `companyID` |
| `autotask_create_quote` | Create a quote | `name`, `companyID` (required) |
| `autotask_update_opportunity` | Update an opportunity | `opportunityId` (required), plus any field in the tool schema (stage, status, per-period revenue/cost, UDFs, …) |
| `autotask_search_contracts` | Search contracts | `companyID` |
| `autotask_search_invoices` | Search invoices | `companyID` |

## Configuration Items

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_configuration_items` | Search configuration items | `searchTerm`, `companyID` |
| `autotask_update_configuration_item` | Change a configuration item's product, serial number or reference title (only fields that change are sent, as a PATCH) | `id` (required), `productID`, `serialNumber`, `referenceTitle` |

## Products

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_get_product` | Get a product | `productId` (required) |
| `autotask_search_products` | Search products | `searchTerm`, `isActive` |
| `autotask_check_product` | Read-only: whether `autotask_create_product` would create this product, and any existing product with the same name or the same manufacturer and model | as `autotask_create_product` |
| `autotask_create_product` | Create a product with a manufacturer and model; returns an existing one instead of creating a duplicate | `name`, `manufacturerName`, `manufacturerProductName` (required), `templateProductId` or `productBillingCodeID` |
| `autotask_check_service` | Read-only: checks a service create, or an update when `serviceId` is given, without sending it: problems, old and new values, price warnings | as the create or update |
| `autotask_create_service` | Create a recurring service in the catalogue. Refused when the name exists | `name`, `unitPrice`, `periodType`, `billingCodeID` (required) |
| `autotask_update_service` | Update a service, or switch it off with `isActive: false` (the API cannot delete services) | `serviceId` (required), fields to change |
| `autotask_check_service_bundle` | Read-only: the same check for every service bundle change | `action`, then the arguments of that change |
| `autotask_list_service_bundle_services` | List the services in a bundle | `serviceBundleId` (required) |
| `autotask_create_service_bundle` | Create an empty service bundle. Refused when the name exists | `name`, `periodType`, `billingCodeID` (required) |
| `autotask_update_service_bundle` | Update a bundle's own fields | `serviceBundleId` (required), fields to change |
| `autotask_delete_service_bundle` | Delete a bundle. Refused when a contract uses it | `serviceBundleId` (required) |
| `autotask_add_service_to_bundle` | Add a service to a bundle | `serviceBundleId`, `serviceId` (required) |
| `autotask_remove_service_from_bundle` | Remove a service from a bundle | `serviceBundleId`, `bundleServiceId` (required) |
| `autotask_list_contract_charges` | List contract charges by contract, date, name or billed state | `contractID`, `name`, `purchasedAfter`, `purchasedBefore`, `isBilled`, `pageSize` (at least one filter) |
| `autotask_check_contract_charges` | Read-only: checks adding, changing or deleting contract charges without doing it | `action`, then the arguments of that write |
| `autotask_create_contract_charges` | Add 1 to 25 charges. What is left out is copied from the last charge of that name; a second one in the same month is refused | `charges`, `totalAmount` (required) |
| `autotask_update_contract_charge` | Change a charge that has not been billed | `chargeId`, `companyName` (required), fields to change |
| `autotask_delete_contract_charge` | Delete a charge that has not been billed | `chargeId`, `companyName` (required) |

## Tasks

| Tool | Description | Key Parameters |
|------|-------------|----------------|
| `autotask_search_tasks` | Search project tasks | `projectID`, `assignedResourceID` |
| `autotask_create_task` | Create a project task. An assigned resource also needs a role: pass `assignedResourceRoleID` or `assignedResourceRoleName`, or omit both to use the resource's only active role | `title`, `projectID`, `status` (required), `phaseID`, `assignedResourceID`, `assignedResourceRoleID`, `assignedResourceRoleName`, `startDateTime`, `endDateTime` |
| `autotask_update_task` | Update a project task; only provided fields change. `projectID` is read from the task when omitted | `taskId` (required), `status`, `assignedResourceID`, `assignedResourceRoleID`/`assignedResourceRoleName`, `endDateTime`, `startDateTime`, `phaseID`, `title`, `description` |

## Picklist Discovery

| Tool | Description |
|------|-------------|
| `autotask_list_queues` | List all available ticket queues |
| `autotask_list_ticket_statuses` | List all ticket status values |
| `autotask_list_ticket_priorities` | List all ticket priority levels |
| `autotask_list_billing_codes` | List billing codes (work types), filterable by name, use type and active |
| `autotask_get_field_info` | Get field definitions for any entity type |

## Response Format

All search tools return a compact response format:

```json
{
  "summary": "Found N items (showing X-Y)",
  "items": [...],
  "total": N,
  "page": 1,
  "pageSize": 25
}
```

Each item includes an `_enhanced` field with resolved human-readable names for company and resource IDs.
