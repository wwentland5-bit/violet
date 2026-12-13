# Adds the iPhone build that was just published to altstore.json (newest first),
# so signers with "sources" and the app's own update check can see it.
import json, os, sys, datetime
version, url, size, notes = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
path = 'altstore.json'
src = json.load(open(path))
app = src['apps'][0]
app['versions'] = [v for v in app['versions'] if v['version'] != version]
app['versions'].insert(0, {
    'version': version,
    'date': datetime.datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%SZ'),
    'localizedDescription': notes,
    'downloadURL': url,
    'size': size,
    'minOSVersion': '16.0',
})
app['versions'] = app['versions'][:10]
json.dump(src, open(path, 'w'), indent=2)
print('altstore.json now at', version)
