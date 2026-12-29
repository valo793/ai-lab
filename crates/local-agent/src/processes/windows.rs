use super::{Cancellation, Command, Output};
use crate::{Error, Result};
use std::{
    ffi::OsStr,
    fs::File,
    io::{self, Read},
    mem::{size_of, size_of_val, zeroed},
    os::windows::{ffi::OsStrExt, io::FromRawHandle},
    ptr::{null, null_mut},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_FAILED, WAIT_OBJECT_0,
    },
    Security::{
        GetTokenInformation, TokenElevation, SECURITY_ATTRIBUTES, TOKEN_ELEVATION, TOKEN_QUERY,
    },
    System::{JobObjects::*, Pipes::CreatePipe, Threading::*},
};

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

const MAX_OUTPUT: usize = 64 * 1024;
const INHERITED: [&str; 12] = [
    "SystemRoot",
    "SystemDrive",
    "ComSpec",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "NUMBER_OF_PROCESSORS",
];

fn os_error() -> Error {
    io::Error::last_os_error().into()
}

fn pipe() -> Result<(Handle, Handle)> {
    let mut read = null_mut();
    let mut write = null_mut();
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    if unsafe { CreatePipe(&mut read, &mut write, &attributes, 0) } == 0 {
        return Err(os_error());
    }
    Ok((Handle(read), Handle(write)))
}

type Reader = thread::JoinHandle<io::Result<(Vec<u8>, bool)>>;

fn capture(handle: Handle) -> Result<Reader> {
    let file = unsafe { File::from_raw_handle(handle.0) };
    std::mem::forget(handle);
    Ok(thread::Builder::new().spawn(move || {
        let mut file = file;
        let mut output = Vec::new();
        let mut truncated = false;
        let mut buffer = [0; 8192];
        loop {
            let size = file.read(&mut buffer)?;
            if size == 0 {
                break;
            }
            let keep = size.min(MAX_OUTPUT - output.len());
            output.extend_from_slice(&buffer[..keep]);
            truncated |= keep < size;
        }
        Ok((output, truncated))
    })?)
}

fn decode_output(bytes: &[u8], mut truncated: bool) -> (String, bool) {
    let mut text = String::from_utf8_lossy(bytes).into_owned();
    if text.len() > MAX_OUTPUT {
        let mut end = MAX_OUTPUT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        truncated = true;
    }
    (text, truncated)
}

fn unelevated() -> Result<()> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(os_error());
    }
    let token = Handle(token);
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut size = 0;
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut size,
        )
    } == 0
    {
        return Err(os_error());
    }
    if elevation.TokenIsElevated != 0 {
        return Err(Error::new(
            "command_not_allowed",
            "Execução a partir de um agente elevado recusada",
        ));
    }
    Ok(())
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

fn quote(output: &mut Vec<u16>, input: &OsStr) {
    output.push(b'"' as u16);
    let mut slashes = 0;
    for unit in input.encode_wide() {
        match unit {
            92 => slashes += 1,
            _ => {
                let count = if unit == 34 { slashes * 2 + 1 } else { slashes };
                output.extend(std::iter::repeat_n(92, count));
                output.push(unit);
                slashes = 0;
            }
        }
    }
    output.extend(std::iter::repeat_n(92, slashes * 2));
    output.push(b'"' as u16);
}

// The handle list and its backing storage must outlive CreateProcessW.
struct Attributes(Vec<usize>);

impl Attributes {
    fn handles(handles: &mut [HANDLE]) -> Result<Self> {
        let mut size = 0;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        }
        if size == 0 {
            return Err(os_error());
        }
        let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
        let ptr = storage.as_mut_ptr().cast();
        if unsafe { InitializeProcThreadAttributeList(ptr, 1, 0, &mut size) } == 0 {
            return Err(os_error());
        }
        let attributes = Self(storage);
        if unsafe {
            UpdateProcThreadAttribute(
                ptr,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_mut_ptr().cast(),
                std::mem::size_of_val(handles),
                null_mut(),
                null_mut(),
            )
        } == 0
        {
            return Err(os_error());
        }
        Ok(attributes)
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.0.as_mut_ptr().cast());
        }
    }
}

pub(crate) fn run(
    command: Command,
    cancellation: Cancellation,
    git_status: bool,
) -> Result<Output> {
    if cancellation.is_cancelled() {
        return Err(Error::new("cancelled", "Execução cancelada"));
    }
    unelevated()?;
    let start = Instant::now();
    let job = Handle(unsafe { CreateJobObjectW(null(), null()) });
    if job.0.is_null() {
        return Err(os_error());
    }
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            job.0,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(os_error());
    }
    let (stdout, stdout_child) = pipe()?;
    let (stderr, stderr_child) = pipe()?;
    let (stdin_child, stdin) = pipe()?;
    drop(stdin);
    for handle in [&stdout, &stderr] {
        if unsafe { SetHandleInformation(handle.0, HANDLE_FLAG_INHERIT, 0) } == 0 {
            return Err(os_error());
        }
    }
    let mut inherited = [stdin_child.0, stdout_child.0, stderr_child.0];
    let mut attributes = Attributes::handles(&mut inherited)?;
    let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = stdin_child.0;
    startup.StartupInfo.hStdOutput = stdout_child.0;
    startup.StartupInfo.hStdError = stderr_child.0;
    startup.lpAttributeList = attributes.0.as_mut_ptr().cast();
    let mut info: PROCESS_INFORMATION = unsafe { zeroed() };
    let application = wide(command.program.as_os_str());
    let cwd = wide(command.cwd.as_os_str());
    let mut arguments = Vec::new();
    quote(&mut arguments, command.program.as_os_str());
    for arg in &command.args {
        arguments.push(b' ' as u16);
        quote(&mut arguments, OsStr::new(arg));
    }
    arguments.push(0);
    let mut variables = Vec::new();
    if git_status {
        variables.push("GIT_OPTIONAL_LOCKS=0".into());
        variables.push("GIT_TERMINAL_PROMPT=0".into());
    }
    for name in INHERITED {
        if let Some(value) = std::env::var_os(name) {
            let mut variable = std::ffi::OsString::from(name);
            variable.push("=");
            variable.push(value);
            variables.push(variable);
        }
    }
    let mut search = std::ffi::OsString::from("PATH=");
    if let Some(directory) = command.program.parent() {
        search.push(directory);
    }
    if let Some(system_root) = std::env::var_os("SystemRoot") {
        search.push(";");
        search.push(std::path::Path::new(&system_root).join("System32"));
    }
    variables.push(search);
    let mut environment: Vec<u16> = variables.iter().flat_map(|var| wide(var)).collect();
    if environment.is_empty() {
        environment.push(0);
    }
    environment.push(0);
    let flags = CREATE_SUSPENDED
        | CREATE_NO_WINDOW
        | CREATE_UNICODE_ENVIRONMENT
        | EXTENDED_STARTUPINFO_PRESENT;
    if unsafe {
        CreateProcessW(
            application.as_ptr(),
            arguments.as_mut_ptr(),
            null(),
            null(),
            1,
            flags,
            environment.as_ptr().cast(),
            cwd.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        )
    } == 0
    {
        let error = io::Error::last_os_error();
        return Err(if error.raw_os_error() == Some(740) {
            Error::new("command_not_allowed", "O programa exige elevação")
        } else {
            error.into()
        });
    }
    let process = Handle(info.hProcess);
    let main_thread = Handle(info.hThread);
    if unsafe { AssignProcessToJobObject(job.0, process.0) } == 0 {
        let error = os_error();
        unsafe {
            TerminateProcess(process.0, 1);
        }
        return Err(error);
    }
    drop((stdin_child, stdout_child, stderr_child));
    let stdout = capture(stdout)?;
    let stderr = capture(stderr)?;
    if !cancellation.is_cancelled() && unsafe { ResumeThread(main_thread.0) } == u32::MAX {
        return Err(os_error());
    }
    let mut exit_code = None;
    let (cancelled, timed_out) = loop {
        let cancelled = cancellation.is_cancelled();
        let timed_out = !cancelled && start.elapsed() >= Duration::from_secs(command.timeout_s);
        if cancelled || timed_out {
            break (cancelled, timed_out);
        }
        match unsafe { WaitForSingleObject(process.0, 20) } {
            WAIT_OBJECT_0 => {
                let mut code = 0;
                if unsafe { GetExitCodeProcess(process.0, &mut code) } == 0 {
                    return Err(os_error());
                }
                exit_code = Some(code);
                break (false, false);
            }
            WAIT_FAILED => return Err(os_error()),
            _ => (),
        }
    };
    drop(job);
    let join = |reader: Reader| -> Result<_> {
        Ok(reader
            .join()
            .map_err(|_| Error::new("io", "Captura de saída interrompida"))??)
    };
    let (stdout, out_truncated) = join(stdout)?;
    let (stderr, err_truncated) = join(stderr)?;
    let (stdout, out_truncated) = decode_output(&stdout, out_truncated);
    let (stderr, err_truncated) = decode_output(&stderr, err_truncated);
    Ok(Output {
        exit_code,
        duration_ms: start.elapsed().as_millis(),
        truncated: out_truncated || err_truncated,
        timed_out,
        cancelled,
        stdout,
        stderr,
    })
}
