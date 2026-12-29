# Unit tests for the brightcone-replay Python integration helpers.

from brightcone_replay import pseudonymize_user_id, render_replay_script


def test_pseudonymize_user_id_never_exposes_email() -> None:
    first = pseudonymize_user_id("alice@gmail.com")
    second = pseudonymize_user_id("  ALICE@GMAIL.COM ")

    assert first == second
    assert first.startswith("usr_")
    assert "@" not in first


def test_render_replay_script_escapes_attributes_and_defers_consent() -> None:
    tag = render_replay_script(
        project_key="bc_live_A12345678901234567890123",
        api_base_url="http://127.0.0.1:8000/api/v1",
    )

    assert "s.setAttribute('data-project-key', k);" in tag
    assert "s.setAttribute('data-api-base-url', 'http://127.0.0.1:8000/api/v1');" in tag
    assert "s.setAttribute('data-consent', 'false');" in tag
    assert "})(window, document, 'bc_live_A12345678901234567890123');" in tag
