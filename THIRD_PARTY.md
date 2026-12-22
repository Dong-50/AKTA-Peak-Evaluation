# Runtime components

Setup retrieves the following packages from their official distribution channels and verifies SHA-256 hashes before installation. Their licenses remain in effect.

| Component | Upstream | License location in the installed program |
| --- | --- | --- |
| CPython 3.14.11, Windows x64 | [Python.org](https://www.python.org/ftp/python/3.14.11/) | `core/runtime/LICENSE.txt` |
| NumPy 2.5.5, including BLAS and LAPACK | [PyPI](https://pypi.org/project/numpy/2.5.5/) | `core/runtime/numpy-2.5.5.dist-info/licenses/` |
| orjson 3.13.0 | [Source archive](https://files.pythonhosted.org/packages/f2/72/380b97dc45bd162d23afe5194721ef678d9eac7cfaa549fe2873f7f0a518/orjson-3.13.0.tar.gz) | `core/runtime/orjson-3.13.0.dist-info/licenses/` |
| Microsoft WebView2 SDK 1.0.2903.40 | [NuGet](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2903.40) | `core/app/LICENSE.txt` and `core/app/NOTICE.txt` |

Paths are relative to the version directory under `Program`. The Python search path is configured in `python314._pth`. The build uses Pillow to draw toolbar icons. Windows supplies .NET Framework and a separately installed WebView2 Runtime.

AKTA Peak Evaluation is an independent project. ÄKTA and UNICORN are trademarks of their respective owners. The project has no affiliation with or endorsement from Cytiva.
