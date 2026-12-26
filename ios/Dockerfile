# The image `scripts/swift.sh` runs the iPhone app's logic package in when
# there is no `swift` on PATH (ios/AGENTS.md). It is the official Swift image
# plus the headers for the system's SQLite, which `DielysStore` links against.
# On a Mac, and on an iPhone, the SDK already has them.
#
# The base tag is pinned here and in .github/workflows/ci.yml; change both
# together, and change IMAGE_REVISION in scripts/swift.sh so the image is rebuilt.
FROM swift:6.4-noble
RUN apt-get update \
    && apt-get install -y --no-install-recommends libsqlite3-dev \
    && rm -rf /var/lib/apt/lists/*
