package com.crammer.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * Safety net: every 15 minutes (the shortest Android allows) check the stream is still running and
 * restart it if the system stopped it. Also refreshes the widgets so they show their true state, and
 * now and then looks for a new version of the app (see Updater).
 */
public class WatchdogJob extends JobService {
    private static final int JOB_ID = 7;

    static void schedule(Context c) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null || js.getPendingJob(JOB_ID) != null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, WatchdogJob.class))
                .setPeriodic(15 * 60 * 1000L)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build();
        try {
            js.schedule(job);
        } catch (RuntimeException ignored) {
            // scheduling is best-effort
        }
    }

    static void cancel(Context c) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js != null) js.cancel(JOB_ID);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        if (Prefs.widgetIds(this).length == 0) {
            cancel(this);
            return false;
        }
        PriceService.start(this);
        PriceWidgetProvider.renderAll(this);
        // about twice a day, while nobody is in the app: a new version of the app installs itself
        if (!Updater.dueInBackground(this)) return false; // nothing left running on this job's thread
        new Thread(() -> {
            try {
                Updater.background(this);
            } finally {
                jobFinished(params, false);
            }
        }, "crammer-update").start();
        return true; // still working: jobFinished says when it is done
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
