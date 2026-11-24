# Code Space descriptions

This folder is kept by Branch Space. `system.yaml` says what the project is for and which parts it has;
`code/<path>.yaml` holds short descriptions of what the classes and functions in `<path>` are for. Only purpose is
written down here: names, signatures and imports are read from the code itself. Each description carries a
fingerprint of the code it describes, so Branch Space can tell when the code has changed since it was written.
Fingerprints are written by Branch Space (or `branch-space map confirm`), never by hand.
