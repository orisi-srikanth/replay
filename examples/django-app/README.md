# Django Integration Example

Install the helper package locally from `integrations/replay-python`:

```powershell
pip install -e ../../integrations/replay-python
```

Render the script tag in your base template context and pass a pseudonymous user ID once authenticated:

```python
from brightcone_replay import pseudonymize_user_id, render_replay_script

def replay_context(request):
    return {
        "brightcone_script": render_replay_script(
            project_key="REPLACE_WITH_PROJECT_KEY",
            api_base_url="http://127.0.0.1:8000/api/v1",
        ),
        "brightcone_user_id": (
            pseudonymize_user_id(request.user.pk) if request.user.is_authenticated else ""
        ),
    }
```
