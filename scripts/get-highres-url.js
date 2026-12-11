const fs = require('fs');
const apiKey = fs.readFileSync('/tmp/mimir_key.txt', 'utf8').trim();
const itemId = '00000000-0000-4000-8000-000000000000'; // placeholder: set to a Mimir item id in your tenant

fetch('https://us.mjoll.no/api/v1/items/' + itemId, {
  headers: { 'Accept': 'application/json', 'x-mimir-cognito-id-token': 'Bearer ' + apiKey }
}).then(r => r.json()).then(d => {
  console.log('width:', d.technicalMetadata?.formData?.technical_video_width);
  console.log('height:', d.technicalMetadata?.formData?.technical_video_height);
  console.log('highRes (first 120 chars):', (d.highRes || 'null').substring(0, 120));
  fs.writeFileSync('/tmp/highres_url.txt', d.highRes || '');
  console.log('Full URL written to /tmp/highres_url.txt');
}).catch(e => console.error(e.message));
