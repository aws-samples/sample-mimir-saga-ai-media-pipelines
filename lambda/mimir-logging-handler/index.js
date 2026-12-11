const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { randomUUID } = require('crypto');

const secretsClient = new SecretsManagerClient();
// Set by the stack from MimirInstance (lib/mimir-api-base.ts); us when unset.
const MIMIR_BASE_URL = process.env.MIMIR_API_BASE || 'https://us.mjoll.no';

let cachedMimirApiKey = null;
let cachedChapterFormId = null;

// JSON.stringify replacer for log lines: drops the query string of every URL,
// where a pre-signed URL carries its signature (X-Amz-*). Same as
// stripUrlQueries in lambda/*/source-media.js.
function stripUrlQueries(_key, value) {
  return typeof value === 'string' ? value.replace(/(https?:\/\/[^\s"?#]*)\?[^\s"#]*/gi, '$1?<query omitted>') : value;
}

const CHAPTER_FIELD_KEY = 'chapterTitle';
const CHAPTER_VIEW_TYPES = [
  'scheduler', 'createPlaceholder', 'search', 'item', 'folder',
  'upload', 'share', 'copyItem', 'editing', 'newVersion',
];

// The chapterTitle layout entry for one view. Mimir's item Logging table builds
// its columns from views.item and reads each cell as formData[<entry id>], while
// the event form and Settings match entries to fields by fieldId. Mimir stores
// event values under the field's id, so the entry id must equal the field id or
// the column shows '-' while the form still shows the title. In the item view
// (the Logging form) the field must be visible for the column to render. A new
// item-view entry defaults to multiline with 2 minimum lines (fieldHeight); an
// existing entry keeps the admin's multiline and fieldHeight choice.
function chapterLayout(fieldUuid, viewType, existing) {
  const isNew = !existing;
  const entry = {
    visible: true, flex: 12, multiline: false, fieldHeight: 2, showAlways: true,
    ...(existing || {}),
    id: fieldUuid, fieldId: CHAPTER_FIELD_KEY, mdfSource: 'ChapterMarker',
  };
  if (viewType === 'item') {
    entry.visible = true;
    if (isNew) entry.multiline = true;
  }
  return entry;
}

// Builds the ChapterMarker MDF to PUT. Without a `views` config the logging UI
// flags each event as "Model appears to be missing for this event". `existing` is
// the MDF as Mimir returns it: everything in it (other fields such as ones a Mimir
// admin added, their view entries, other views, permissions) is kept, and only the
// chapterTitle field and its view entries are added or corrected.
function buildChapterMdfBody(fieldUuid, existing = {}) {
  const oldFields = Array.isArray(existing.fields) ? existing.fields : [];
  const chapterField = { id: fieldUuid, fieldId: CHAPTER_FIELD_KEY, type: 'text', required: false };
  const fields = oldFields.some(f => f.fieldId === CHAPTER_FIELD_KEY)
    ? oldFields.map(f => (f.fieldId === CHAPTER_FIELD_KEY ? { ...f, id: fieldUuid } : f))
    : [chapterField, ...oldFields];

  const views = { ...(existing.views || {}) };
  for (const v of CHAPTER_VIEW_TYPES) {
    const entries = Array.isArray(views[v]) ? views[v] : [];
    const old = entries.find(e => e.fieldId === CHAPTER_FIELD_KEY);
    const mine = chapterLayout(fieldUuid, v, old);
    views[v] = old ? entries.map(e => (e === old ? mine : e)) : [mine, ...entries];
  }

  return {
    ...existing,
    label: existing.label || 'ChapterMarker',
    displayName: existing.displayName || 'Chapter Marker',
    active: true,
    rule: existing.rule || '{chapterTitle}', // Show the chapter title as the event description
    color: existing.color || '#4A90D9FF',
    icon: existing.icon || 'bookmark',
    fields,
    views,
    viewSections: existing.viewSections || { item: [] },
  };
}

// True when the MDF lacks what the Logging form and table need: the chapterTitle
// field, and in every view a chapterTitle entry whose id is the field's id
// (and visible in the item view). Multiline is the admin's choice and is not
// checked.
function chapterMdfNeedsRepair(mdf) {
  const field = (mdf?.fields || []).find(f => f.fieldId === CHAPTER_FIELD_KEY);
  if (!field?.id) return true;
  return CHAPTER_VIEW_TYPES.some(v => {
    const entry = (Array.isArray(mdf.views?.[v]) ? mdf.views[v] : []).find(e => e.fieldId === CHAPTER_FIELD_KEY);
    if (!entry || entry.id !== field.id) return true;
    return v === 'item' && entry.visible !== true;
  });
}

async function getMimirApiKey() {
  if (cachedMimirApiKey) return cachedMimirApiKey;
  
  const response = await secretsClient.send(
    new GetSecretValueCommand({ SecretId: process.env.MIMIR_API_KEY_SECRET_ARN })
  );
  cachedMimirApiKey = response.SecretString;
  return cachedMimirApiKey;
}

async function getChapterFormId(apiKey) {
  // Return cached value if available
  if (cachedChapterFormId) return cachedChapterFormId;

  // Check if formId is provided via environment variable
  if (process.env.CHAPTER_FORM_ID) {
    cachedChapterFormId = process.env.CHAPTER_FORM_ID;
    console.log(`Using CHAPTER_FORM_ID from environment: ${cachedChapterFormId}`);
    return cachedChapterFormId;
  }

  const base = `${MIMIR_BASE_URL}/api/v1/mdfs`;
  const headers = {
    'Content-Type': 'application/json',
    'x-mimir-cognito-id-token': `Bearer ${apiKey}`,
  };

  try {
    // Fetch available MDFs from Mimir
    const response = await fetch(base, { method: 'GET', headers });
    if (!response.ok) {
      throw new Error(`Failed to fetch MDFs: ${response.status}`);
    }

    const data = await response.json();
    const mdfs = data._embedded?.collection || [];

    // Look for an existing ChapterMarker MDF (case-insensitive, timed-metadata)
    const chapterMdf = mdfs.find(mdf =>
      mdf.flavor === 'timed-metadata' &&
      (mdf.label?.toLowerCase() === 'chaptermarker' || mdf.displayName?.toLowerCase() === 'chapter marker')
    );

    let mdfId;
    let full = {};

    const getFullMdf = async (id) => {
      const res = await fetch(`${base}/${id}`, { headers });
      if (!res.ok) throw new Error(`GET MDF ${res.status}`);
      return res.json();
    };

    if (chapterMdf) {
      mdfId = chapterMdf.id;
      // Fetch the full MDF: the repair PUT merges into it, so it must be known.
      try {
        full = await getFullMdf(mdfId);
      } catch (err) {
        // Without the current MDF a PUT could drop fields an admin added: use it as is.
        console.warn(`Could not fetch full ChapterMarker MDF ${mdfId} (${err.message}); using it without repair`);
        cachedChapterFormId = mdfId;
        return cachedChapterFormId;
      }
      if (!chapterMdfNeedsRepair(full)) {
        cachedChapterFormId = mdfId;
        console.log(`Found fully-configured ChapterMarker MDF: ${mdfId}`);
        return cachedChapterFormId;
      }
      console.log(`ChapterMarker MDF ${mdfId} needs chapterTitle field/view configuration - repairing`);
    } else {
      // Create the ChapterMarker MDF (fields/views are added by the PUT below)
      console.log('ChapterMarker MDF not found, creating it...');
      const createResponse = await fetch(base, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          label: 'ChapterMarker',
          displayName: 'Chapter Marker',
          flavor: 'timed-metadata',
          active: true,
          fields: [],
        }),
      });

      if (createResponse.ok) {
        mdfId = (await createResponse.json()).id;
        console.log(`Created ChapterMarker MDF: ${mdfId}`);
      } else {
        // Creation failed (e.g. permissions) - fall back to another timed-metadata MDF
        console.log(`Failed to create ChapterMarker MDF (${createResponse.status}), falling back`);
        const shotMdf = mdfs.find(mdf =>
          mdf.flavor === 'timed-metadata' &&
          (mdf.label?.toLowerCase() === 'shot' || mdf.displayName?.toLowerCase() === 'shot')
        );
        const fallback = shotMdf || mdfs.find(mdf => mdf.flavor === 'timed-metadata');
        if (fallback) {
          cachedChapterFormId = fallback.id;
          console.log(`Using fallback timed-metadata MDF: ${fallback.id} (${fallback.label})`);
          return cachedChapterFormId;
        }
        throw new Error('No suitable timed-metadata MDF found in Mimir');
      }
    }

    // Configure (or repair) the MDF, merged into what Mimir has, so the logging UI
    // recognizes the model. Reuse the existing field id when present. Mimir may
    // give a new field its own id, so read the MDF back and, if the view entries
    // no longer match the field id, PUT once more with the id Mimir stored.
    let fieldUuid = (full.fields || []).find(f => f.fieldId === CHAPTER_FIELD_KEY)?.id || randomUUID();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const updateResponse = await fetch(`${base}/${mdfId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(buildChapterMdfBody(fieldUuid, full)),
      });
      if (!updateResponse.ok) {
        const body = await updateResponse.text().catch(() => '');
        console.warn(`Failed to configure ChapterMarker MDF (${updateResponse.status}): ${body.slice(0, 200)}`);
        break;
      }
      try {
        full = await getFullMdf(mdfId);
      } catch (err) {
        console.warn(`Configured ChapterMarker MDF ${mdfId} but could not read it back (${err.message})`);
        break;
      }
      if (!chapterMdfNeedsRepair(full)) {
        console.log(`Configured ChapterMarker MDF ${mdfId} with fields + views`);
        break;
      }
      const storedId = (full.fields || []).find(f => f.fieldId === CHAPTER_FIELD_KEY)?.id;
      if (attempt === 2 || !storedId) {
        console.warn(`ChapterMarker MDF ${mdfId} still lacks a matching chapterTitle view entry after repair`);
        break;
      }
      fieldUuid = storedId;
    }

    cachedChapterFormId = mdfId;
    return cachedChapterFormId;

  } catch (error) {
    console.error('Error fetching/creating Chapter form ID:', error);
    throw error;
  }
}

exports.buildChapterMdfBody = buildChapterMdfBody;
exports.chapterMdfNeedsRepair = chapterMdfNeedsRepair;

exports.handler = async (event) => {
  console.log('Mimir logging handler received:', JSON.stringify(event, stripUrlQueries, 2));
  
  try {
    const { itemId, chapters, mimirApiKey } = event;
    
    if (!chapters || chapters.length === 0) {
      console.log('No chapters to create');
      return {
        itemId: itemId,
        chaptersCreated: 0,
        status: 'success',
        message: 'No chapters to create',
        timestamp: new Date().toISOString()
      };
    }
    
    // Get Mimir API key
    const apiKey = mimirApiKey || await getMimirApiKey();
    
    // Get the appropriate Chapter/Shot form ID dynamically
    const chapterFormId = await getChapterFormId(apiKey);
    
    // Format chapters according to Mimir's timed metadata schema
    const timedMetadataItems = {};
    
    chapters.forEach(chapter => {
      // Generate unique ID for each chapter
      const chapterId = `${itemId}-${chapter.startMs}-${chapter.endMs}`;
      
      timedMetadataItems[chapterId] = {
        id: chapterId,
        startMs: chapter.startMs,
        endMs: chapter.endMs,
        data: {
          formId: chapterFormId, // Dynamically determined MDF ID
          formData: {
            chapterTitle: chapter.title
          }
        }
      };
    });
    
    const requestBody = {
      items: timedMetadataItems
    };
    
    console.log('Updating Mimir with chapters:', JSON.stringify(requestBody, null, 2));
    
    // Call Mimir API to update timed metadata
    const mimirUrl = `${MIMIR_BASE_URL}/api/v1/items/${itemId}/timedMetadata`;
    
    const response = await fetch(mimirUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-mimir-cognito-id-token': `Bearer ${apiKey}`
      },
      body: JSON.stringify(requestBody)
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      // Mimir answers 403 "This action is not allowed." when the API key's user
      // may not edit timed metadata: name that, since the fix is a Mimir role change.
      if (response.status === 403) {
        throw new Error(`the Mimir API key's user lacks permission for editing timed metadata (chapters) on item ${itemId} (Mimir: 403 ${errorText.slice(0, 200)})`);
      }
      throw new Error(`Mimir API error: ${response.status} ${response.statusText} - ${errorText}`);
    }
    
    console.log(`Successfully created ${chapters.length} chapters in Mimir`);
    
    return {
      itemId: itemId,
      chaptersCreated: chapters.length,
      status: 'success',
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    // Throw, so the state machine's catch marks this item failed instead of the
    // run ending SUCCEEDED with no chapters in Mimir.
    console.error('Error in mimir logging handler:', error);
    throw error;
  }
};
