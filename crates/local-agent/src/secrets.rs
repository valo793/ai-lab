pub fn blocked(path: &str) -> bool {
    path.split('/').any(|part| {
        let name = part.to_ascii_lowercase();
        name.starts_with(".env")
            || name.starts_with("id_")
            || [".pem", ".key", ".pfx", ".p12", ".kdbx"]
                .iter()
                .any(|ext| name.ends_with(*ext))
            || [
                ".ssh",
                ".aws",
                ".npmrc",
                ".netrc",
                ".git",
                ".gnupg",
                ".docker",
                ".git-credentials",
                "credentials",
                "credentials.json",
                "secrets.json",
                "appsettings.secrets.json",
            ]
            .contains(&name.as_str())
    })
}
