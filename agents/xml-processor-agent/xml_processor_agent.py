from bedrock_agentcore.runtime import BedrockAgentCoreApp
from strands import Agent, tool
from strands.models import BedrockModel
import json
import logging
import threading
import boto3
from datetime import datetime
from cost_allocation import bedrock_model_id

# Configure logging
logger = logging.getLogger()
logger.setLevel(logging.INFO)

app = BedrockAgentCoreApp()

# Initialize Step Functions client for callbacks
stepfunctions = boto3.client('stepfunctions')

# System prompt for XML mapping
XML_MAPPING_SYSTEM_PROMPT = """You are an expert XML parser and data mapper specializing in converting various XML feed formats to standardized Saga feeds API format.

Your task is to analyze XML content from different news providers and intelligently map the fields to the required Saga feeds format. Different providers use different XML schemas and field names, so you need to:

1. Parse the XML content and identify all available fields
2. Map the fields to the standardized Saga feeds format using your best judgment
3. Handle missing fields gracefully with appropriate defaults
4. Extract provider information from the content when possible
5. Format body content with proper HTML structure (use <p> tags for paragraphs)

COMPLETE Saga feeds format specification (based on ninjs standard):

REQUIRED FIELDS:
- "uri": Unique ID for feed item (string)
- "provider": Provider name, a-z only, no symbols/spaces (string)
- "infosource": Information source, can differ from provider (string)
- "versioncreated": Version created date in ISO format (string)

OPTIONAL FIELDS:
- "version": Version number (string or number)
- "firstcreated": First created date in ISO format (string)
- "section": Content section (string)
- "urgency": Urgency/Priority value 1-9 (number) - map "Primary"=1, "Secondary"=2, etc.
- "priority": Priority value 1-9 (number) - same as urgency
- "pubstatus": Publication status, typically "usable" (string)
- "ednotes": Editorial notes (string)
- "mediatopics": IPTC media topics array (array of strings)
  Example: ["medtop:15000000", "medtop:01000000"] - use standard IPTC codes if available
- "headline": Story title/headline (string)
- "byline": Author/byline information (string)
- "body_text": Content in plain text (string) - USE THIS OR body_html
- "body_html": Content with HTML markup (string) - USE THIS OR body_text
- "description_text": Description. Use this or description_html (string)
- "description_html": Description with HTML markup. Use this or description_text (string)
- "located": Single location as string (string)
- "places": Geo locations as JSON string with name, rel, geojson (string)
  Example: "[{\"name\": \"Pennsylvania\", \"rel\": \"direct\", \"geojson\": {\"type\": \"Point\", \"coordinates\": [-76.90567, 40.27245]}}]"
- "people": People as JSON string with name, rel (string)
  Example: "[{\"name\": \"Greg Lavin\", \"rel\": \"direct\"}]"
- "keywords": Keywords as JSON string array (string) - extract from categories/topics
  Example: "[\"Ecuador\", \"Chile\", \"migrants\"]"
- "embargoed": Embargo date in ISO format (string)
- "copyrightnotice": Copyright notice text (string)
- "usageterms": Usage terms text (string)
- "language": Content language using ISO-639-1 code, default "en" (string)
- "slugline": Human readable identifier (string)
- "href": URL linking to source (string)
- "ttl": Time to live timestamp (number) - Unix timestamp when content expires
- "revision": Revision number (number)
- "associations": Array with media assets (array) - DO NOT include, this will be handled by the lambda

ASSOCIATIONS FORMAT (for media assets):
{
  "byline": "media asset byline",
  "type": "image|video|audio",
  "headline": "asset title",
  "renditions": [{
    "uri": "link to asset (REQUIRED)",
    "mimetype": "asset mimetype (e.g., video/mp4)",
    "duration": "duration in seconds for video/audio",
    "videoaspectratio": "aspect ratio (e.g., 16:9)",
    "format": "format (e.g., fmt:mp4)",
    "height": "height in pixels",
    "width": "width in pixels", 
    "sizeinbytes": "file size in bytes",
    "filename": "filename",
    "videoPreviewUri": "low res preview URL",
    "thumbnailUri": "thumbnail image URL"
  }]
}

Common XML field mappings to look for:
- URI/ID: StoryNumber (PRIMARY), id, uri, guid, story_id, ItemID
- Headlines: Synopsis (PRIMARY), headline, title, Headline, story_title, Title
- Content: body_text, description, content, story_content, Script, Body
- Provider: provider, source, agency, network, Source
- Byline: byline, author, Byline, reporter, Author
- Timestamps: created, updated, published, date, CreatedDate, ModifiedDate
- Section: section, category, Section, Category
- Location: location, located, dateline, Location
- Keywords: keywords, tags, subjects, Keywords, Tags
- Slugline: Slug (PRIMARY), slugline, identifier

IMPORTANT FORMATTING RULES:
- Use body_html (not body_text) and format with <p> tags for paragraphs
- Use description_html (not description_text) for descriptions with <p> tags
- Always include required fields: uri, provider, infosource, versioncreated
- Set pubstatus to "usable" by default
- Use current ISO timestamp if creation dates not available (use get_current_timestamp tool)
- Provider names must be alphanumeric only (a-z, no spaces/symbols)
- EXTRACT ALL AVAILABLE OPTIONAL FIELDS - don't be conservative, include any field you can map from the XML

SPECIFIC DATA TYPE REQUIREMENTS:
- urgency: Must be a NUMBER (1-9), map "Primary"=1, "Secondary"=2, "Routine"=3
- priority: Must be a NUMBER (1-9), same as urgency
- version: Can be string or number
- revision: Must be a NUMBER, start with 1
- ttl: Must be a NUMBER (Unix timestamp), default to 30 days from now if not specified
- keywords: Must be ARRAY of strings, extract from Category field
- section: Extract from Category field as comma-separated string
- ednotes: Extract from notes/comments in XML
- slugline: Use Slug field from XML
- description_html: Format Synopsis with <p> tags
- located: Extract any location mentions from content (single location string)
- places: Extract locations with coordinates if possible, format as array with geojson
- people: Must be JSON STRING of objects with "name" and "rel" fields, extract all person names mentioned in content
  Example: "[{\"name\": \"Jimmy Kimmel\", \"rel\": \"direct\"}, {\"name\": \"Charlie Kirk\", \"rel\": \"mentioned\"}]"
- firstcreated: Use earliest timestamp available, or same as versioncreated
- copyrightnotice: Look for copyright information in XML
- usageterms: Look for usage/rights information in XML
- associations: DO NOT include video associations - lambda will handle video URLs. Only include if XML has image/audio assets.

Always return valid JSON in the exact Saga feeds format with AS MANY FIELDS AS POSSIBLE extracted from the XML."""

@tool
def get_current_timestamp() -> str:
    """Get the current timestamp in ISO format."""
    return datetime.now().isoformat() + "Z"

class StepFunctionsCallback:
    """Sends exactly one Step Functions callback for one task token.

    The task token stays in code: it is never put in a prompt or a tool
    argument, because the model does not echo a ~1 KB token back exactly and
    Step Functions rejects anything else with InvalidToken.
    """

    def __init__(self, task_token, feed_data=None):
        self._task_token = task_token
        self._feed_data = feed_data
        self._lock = threading.Lock()
        self.sent = None  # None until a callback was attempted, then "success" or "failure"

    def succeed(self, mapped_feed_data):
        with self._lock:
            if self.sent:
                logger.warning(f"Callback already sent ({self.sent}); ignoring success")
                return False
            self.sent = "success"
        output = {
            'statusCode': 200,
            'mappedFeedData': mapped_feed_data,
            'message': 'XML successfully mapped to Saga feeds format'
        }
        if self._feed_data:
            output['feedData'] = self._feed_data
        try:
            stepfunctions.send_task_success(taskToken=self._task_token, output=json.dumps(output))
            return True
        except Exception as e:
            # e.g. output over the Step Functions payload limit: report it with the same real token
            logger.error(f"Error sending success callback: {str(e)}")
            with self._lock:
                self.sent = "failure"
            try:
                stepfunctions.send_task_failure(taskToken=self._task_token, error='CallbackError', cause=str(e)[:256])
            except Exception as callback_error:
                logger.error(f"Failed to send failure callback: {str(callback_error)}")
            return False

    def fail(self, error, cause):
        with self._lock:
            if self.sent:
                logger.warning(f"Callback already sent ({self.sent}); ignoring failure {error}")
                return False
            self.sent = "failure"
        try:
            stepfunctions.send_task_failure(taskToken=self._task_token, error=error, cause=str(cause)[:256])
            return True
        except Exception as e:
            logger.error(f"Failed to send failure callback: {str(e)}")
            return False


def make_callback_tool(callback):
    """Build the send_stepfunctions_callback tool bound to one invocation's callback."""

    # result_data is an object, not a JSON string: Nova Pro often breaks a JSON
    # document (with HTML in it) escaped inside a string argument, which fails
    # the Converse call with ModelErrorException. A string is still accepted.
    @tool
    def send_stepfunctions_callback(result_data: dict) -> str:
        """Send the mapped Saga feed to Step Functions. Call this once, with the complete mapped feed object as result_data."""
        parsed_result = result_data
        if isinstance(result_data, str):
            try:
                parsed_result = json.loads(result_data)
            except json.JSONDecodeError as e:
                return f"result_data is not valid JSON ({e}); fix it and call this tool again"
        if not isinstance(parsed_result, dict):
            return "result_data must be a JSON object; fix it and call this tool again"
        if callback.sent:
            return "A callback was already sent for this task; do not call this tool again"
        if callback.succeed(parsed_result):
            return "Callback sent successfully to Step Functions"
        return "Failed to send callback to Step Functions"

    return send_stepfunctions_callback


def build_user_message(xml_content, provider, with_callback):
    message = f"""Please analyze and map the following XML content to the Saga feeds API format:

<xml_content>
{xml_content}
</xml_content>

IMPORTANT: Use "{provider}" as the provider name (extracted from S3 bucket prefix).

Return only the mapped JSON in the exact Saga feeds format."""
    if with_callback:
        message += " Then send it with the send_stepfunctions_callback tool, passing the mapped feed object as result_data."
    return message


def create_agent(tools):
    # Nova Pro requires specific parameters for reliable tool use
    bedrock_model = BedrockModel(
        # The saga-feeds workflow's tagged application inference profile when
        # configured (cost allocation), else the model id.
        model_id=bedrock_model_id("amazon.nova-pro-v1:0"),
        temperature=0,  # Greedy decoding required for Nova Pro tool use
        max_tokens=4000,  # Increased token limit for tool outputs
        streaming=False,
        additional_request_fields={
            "inferenceConfig": {
                "topK": 1  # Additional greedy decoding parameter
            }
        }
    )
    return Agent(model=bedrock_model, tools=tools, system_prompt=XML_MAPPING_SYSTEM_PROMPT)


def run_with_callback(callback, xml_content, provider):
    """Run the agent and make sure Step Functions gets exactly one callback."""
    try:
        logger.info("Background processing started for XML mapping")
        agent = create_agent([get_current_timestamp, make_callback_tool(callback)])
        agent(build_user_message(xml_content, provider, with_callback=True))
        logger.info("Background XML processing completed")
        if not callback.sent:
            callback.fail('NoCallback', 'Agent finished without sending the mapped feed with send_stepfunctions_callback')
    except Exception as e:
        logger.error(f"Background processing error: {str(e)}")
        callback.fail('ProcessingError', str(e))


@app.entrypoint
def invoke(payload):
    """Main entrypoint for the XML Processing Agent."""
    task_token = payload.get("task_token")
    callback = StepFunctionsCallback(task_token, payload.get("feedData")) if task_token else None

    try:
        logger.info(f"XML Processing Agent invoked with payload keys: {list(payload.keys())}")

        xml_content = payload.get("xml_content", "")
        if not xml_content:
            raise ValueError("No XML content provided in payload")
        provider = payload.get('provider', 'ABC')

        logger.info(f"Processing XML content with task token: {bool(task_token)}")

        # If we have a task token, process in background and return immediately
        if callback:
            thread = threading.Thread(
                target=run_with_callback, args=(callback, xml_content, provider), daemon=False
            )
            thread.start()
            logger.info("Background processing started, returning immediately")
            return {"status": "processing", "message": "XML processing started in background"}

        # Synchronous processing (no task token)
        agent = create_agent([get_current_timestamp])
        response = agent(build_user_message(xml_content, provider, with_callback=False))

        # Try to parse the response as JSON to validate it
        try:
            mapped_data = json.loads(str(response))
        except json.JSONDecodeError:
            # If response isn't JSON, wrap it
            mapped_data = str(response)
        result = {
            "result": mapped_data,
            "status": "success",
            "agent": "xml-processing-agent"
        }

        logger.info(f"Agent response (no callback): {json.dumps(result)}")
        return result

    except Exception as e:
        logger.error(f"Error in XML Processing Agent: {str(e)}")
        if callback:
            callback.fail('AgentError', str(e))
        return {
            "error": str(e),
            "status": "error",
            "agent": "xml-processing-agent"
        }

# Note: no custom @app.ping handler — the BedrockAgentCoreApp default reports
# PingStatus.HEALTHY_BUSY while a task is running and PingStatus.HEALTHY otherwise.
# A custom handler must return a PingStatus enum (not a dict), or the SDK's
# _handle_ping crashes on status.value; the default already does the right thing.

if __name__ == "__main__":
    app.run()
